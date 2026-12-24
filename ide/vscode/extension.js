'use strict';
/**
 * RUVI VS Code extension.
 *
 * Runs the RUVI CLI on the current YAML test and shows the result in VS Code:
 * CodeLens buttons above the file, error markers on failed steps, a status bar
 * item, and an "Open report" button for the HTML report.
 *
 * The pure helpers are exported so they can be checked with plain Node:
 *   node -e "const m = require('./ide/vscode/extension.js'); ..."
 */
const path = require('node:path');
const fs = require('node:fs');
const cp = require('node:child_process');

let vscode = null;
try {
  vscode = require('vscode');
} catch {
  vscode = null;
}

/** Read the JSON printed by "ruvi run ... --json" (one run or an array of runs). */
function parseRunJson(stdout) {
  const text = String(stdout || '').trim();
  if (!text) throw new Error('RUVI printed no output.');
  const start = text.search(/[[{]/);
  if (start < 0) throw new Error('RUVI output is not JSON: ' + text.slice(0, 120));
  let data;
  try {
    data = JSON.parse(text.slice(start));
  } catch (err) {
    throw new Error('RUVI output is not valid JSON: ' + err.message);
  }
  const list = Array.isArray(data) ? data : [data];
  return list.filter((r) => r && typeof r === 'object' && Array.isArray(r.steps));
}

/** Strings from a step that also appear in the test YAML (selector, text, url, ...). */
function stepTokens(step) {
  if (!step || typeof step !== 'object') return [];
  const raw = [];
  for (const key of ['selector', 'text', 'from', 'to', 'url', 'module', 'prompt', 'name', 'appId', 'bundleId', 'executable', 'appPath', 'key']) {
    if (typeof step[key] === 'string') raw.push(step[key]);
  }
  if (Array.isArray(step.files)) raw.push(...step.files.map(String));
  if (typeof step.value === 'string' && step.value.length >= 3) raw.push(step.value);
  return [...new Set(raw)]
    .map((t) => String(t).trim())
    .filter((t) => t.length > 0 && !t.includes('{{'));
}

/** Find the YAML line of a step: use its position in the steps list, then fall back to token search. */
function findStepLine(docText, step, index) {
  const lines = String(docText || '').split(/\r?\n/);
  const tokens = stepTokens(step);
  const header = lines.findIndex((line) => /^steps\s*:/.test(line));
  const start = Math.max(0, header);
  if (header >= 0 && typeof index === 'number' && index > 0) {
    if (/^steps\s*:\s*\[/.test(lines[start])) return start;
    // Only dashes at the sequence's own indentation are steps. Nested
    // inputs such as upload.files may themselves contain YAML lists.
    let indentation;
    let position = 0;
    for (let i = start + 1; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*(?:#|$)/.test(line)) continue;
      const item = line.match(/^(\s*)-(?:\s|$)/);
      if (!item && /^\S/.test(line)) break;
      if (!item) continue;
      if (indentation === undefined) indentation = item[1].length;
      if (item[1].length === indentation && ++position === index) return i;
    }
  }
  let fallback = -1;
  for (const token of tokens) {
    for (let i = start + 1; i < lines.length; i++) {
      if (lines[i].includes(token)) return i;
    }
    if (fallback < 0) {
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].includes(token)) {
          fallback = i;
          break;
        }
      }
    }
  }
  if (fallback >= 0) return fallback;
  // No token found (for example a "wait" or "press" step): point at the step list.
  const stepLine = typeof index === 'number' && index > 0 ? start + index : start;
  return Math.max(0, Math.min(lines.length - 1, stepLine));
}

/** True when the CLI exit code or any parsed result says the run did not pass. */
function hasRunFailure(results, exitCode) {
  if (!Array.isArray(results) || results.length === 0) return true;
  if (results.some((r) => !r || r.status !== 'passed')) return true;
  return typeof exitCode === 'number' && exitCode !== 0;
}

/** Diagnostics for failed steps of the given runs against one YAML document. */
function buildDiagnostics(docText, results) {
  const out = [];
  for (const run of results || []) {
    if (run.error) out.push({ line: 0, message: 'RUVI run error: ' + String(run.error).split('\n')[0] });
    for (const s of run.steps || []) {
      if (s.status !== 'failed') continue;
      const first = String(s.error || 'step failed').split('\n')[0];
      out.push({
        line: findStepLine(docText, s.step, s.index),
        message: 'Step ' + s.index + ' failed (' + s.title + '): ' + first,
      });
    }
  }
  return out;
}

/**
 * Decide how to start RUVI: [process.execPath, <cli.js>] for a JS file, or the
 * ruvi command on PATH. shell is true only for a fixed command name on Windows
 * (ruvi.cmd) or a validated bare command name from user settings, never for a
 * path: that keeps a file path out of cmd.exe.
 */
function resolveCli(workspaceDir, settingCli) {
  const isWin = process.platform === 'win32';
  const custom = String(settingCli || '').trim();
  if (custom) {
    const full = path.isAbsolute(custom) ? custom : path.resolve(workspaceDir || '.', custom);
    if (/\.(c|m)?js$/i.test(custom)) return { command: process.execPath, argsPrefix: [full], shell: false };
    if (path.isAbsolute(custom) || /[\\/]/.test(custom)) {
      if (fs.existsSync(full) && fs.statSync(full).isFile()) return { command: full, argsPrefix: [], shell: false };
      return { command: full, argsPrefix: [], shell: false };
    }
    // A bare command name (no path): only safe letters, digits, dash, dot, underscore.
    if (/^[A-Za-z0-9._-]+$/.test(custom)) return { command: custom, argsPrefix: [], shell: isWin };
    return { command: custom, argsPrefix: [], shell: false, error: 'ruvi.cliPath is not a safe path or command name.' };
  }
  const local = workspaceDir ? path.join(workspaceDir, 'dist', 'cli.js') : '';
  if (local && fs.existsSync(local)) return { command: process.execPath, argsPrefix: [local], shell: false };
  return { command: isWin ? 'ruvi.cmd' : 'ruvi', argsPrefix: [], shell: isWin };
}

function execCli(command, args, cwd, shell) {
  return new Promise((resolve) => {
    cp.execFile(
      command,
      args,
      { cwd, env: process.env, maxBuffer: 32 * 1024 * 1024, timeout: 15 * 60 * 1000, shell: !!shell },
      (err, stdout, stderr) => {
        // A failed test exits with code 1 but still prints valid JSON on stdout.
        if (err && err.code === 'ENOENT') {
          resolve({ code: 127, stdout: String(stdout || ''), stderr: 'Command not found: ' + command + '. Set ruvi.cliPath in the user settings, or install ruvi.' });
          return;
        }
        resolve({ code: err && typeof err.code === 'number' ? err.code : err ? 1 : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
      },
    );
  });
}

function activate(context) {
  if (!vscode) return;
  const diag = vscode.languages.createDiagnosticCollection('ruvi');
  const output = vscode.window.createOutputChannel('RUVI');
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90);
  status.text = '$(beaker) RUVI';
  status.tooltip = 'RUVI: run the current YAML test';
  status.show();
  let lastReport = '';

  const workspaceDir = (uri) => {
    const folder = (uri && vscode.workspace.getWorkspaceFolder?.(uri)) || vscode.workspace.workspaceFolders?.[0];
    return folder ? folder.uri.fsPath : process.cwd();
  };
  // Only the user (global) value counts. Workspace and folder settings are ignored,
  // so a checked-out repository cannot choose which command the extension runs.
  const cliSetting = () => {
    const cfg = vscode.workspace.getConfiguration('ruvi');
    const inspected = typeof cfg.inspect === 'function' ? cfg.inspect('cliPath') : undefined;
    if (inspected) return typeof inspected.globalValue === 'string' ? inspected.globalValue : '';
    return cfg.get('cliPath', '');
  };

  function setStatus(text, tooltip) {
    status.text = text;
    if (tooltip) status.tooltip = tooltip;
  }

  async function runTest(flags, fileArg) {
    const editor = vscode.window.activeTextEditor;
    const changed = flags.includes('--changed');
    const file = fileArg || editor?.document.uri.fsPath;
    if (!changed && !file) {
      vscode.window.showWarningMessage('RUVI: open a YAML test file first.');
      return;
    }
    const doc = vscode.workspace.textDocuments?.find((d) => d.uri.fsPath === file)
      || (editor?.document.uri.fsPath === file ? editor?.document : undefined);
    const cwd = workspaceDir(doc?.uri || (file && vscode.Uri.file(file)));
    lastReport = '';
    status.command = undefined;
    if (doc?.isDirty) {
      try {
        if (!(await doc.save()) || doc.isDirty) throw new Error('The file still has unsaved changes.');
      } catch (err) {
        setStatus('$(error) RUVI: save failed', 'RUVI did not run the test');
        vscode.window.showErrorMessage('RUVI: unable to save ' + file + '. ' + err.message);
        return;
      }
    }
    const version = doc?.version;
    const cli = resolveCli(cwd, cliSetting());
    if (cli.error) {
      vscode.window.showErrorMessage('RUVI: ' + cli.error);
      return;
    }
    const cliArgs = ['run', ...(changed ? [] : [file]), '--json', ...flags];
    const args = [...cli.argsPrefix, ...cliArgs];
    output.appendLine('$ ' + cli.command + ' ' + args.join(' '));
    setStatus('$(sync~spin) RUVI: running...', 'RUVI is running the test');
    const res = await execCli(cli.command, args, cwd, cli.shell);
    if (res.stderr.trim()) output.appendLine(res.stderr.trim());
    let results;
    try {
      results = parseRunJson(res.stdout);
      if (results.length === 0) throw new Error('no run result in the output');
    } catch (err) {
      output.appendLine(res.stdout.slice(0, 2000));
      setStatus('$(error) RUVI: error', 'RUVI could not read the result');
      vscode.window.showErrorMessage('RUVI: ' + err.message + (res.stderr ? ' — ' + res.stderr.split('\n')[0] : ''));
      output.show(true);
      return;
    }

    // Never apply diagnostics to a different document or a newer revision.
    if (doc && !doc.isClosed && doc.version === version) {
      const docPath = doc.uri.fsPath;
      const own = results.filter((r) => path.resolve(cwd, r.file || file) === path.resolve(docPath));
      if (own.length > 0) {
        const items = buildDiagnostics(doc.getText(), own).map((d) => {
          const line = Math.max(0, Math.min(doc.lineCount - 1, d.line));
          const range = new vscode.Range(line, 0, line, doc.lineAt(line).text.length);
          const dv = new vscode.Diagnostic(range, d.message, vscode.DiagnosticSeverity.Error);
          dv.source = 'RUVI';
          return dv;
        });
        diag.set(doc.uri, items);
      }
    }

    const passed = results.filter((r) => r.status === 'passed').length;
    const failed = results.length - passed;
    const exitCode = typeof res.code === 'number' ? res.code : 0;
    const exitFailed = failed === 0 && hasRunFailure(results, exitCode);
    // Keep the notification and report linked to the same failure. A load
    // error may have no report, in which case offer the output alone.
    const focus = results.find((r) => r.status !== 'passed') || results[0];
    const report = !exitFailed && focus.id && path.join(cwd, 'runs', focus.id, 'report.html');
    const reportPath = report && fs.existsSync(report) ? report : '';
    lastReport = reportPath;
    for (const r of results) output.appendLine((r.status === 'passed' ? '[PASS] ' : '[FAIL] ') + r.name + ' (' + r.id + ')');
    if (exitFailed) output.appendLine('[FAIL] RUVI exited with code ' + exitCode + (res.stderr.trim() ? ' — ' + res.stderr.trim().split('\n')[0] : ''));
    setStatus(
      failed > 0 || exitFailed ? '$(error) RUVI: ' + (failed > 0 ? failed + ' failed' : 'run failed') : '$(check) RUVI: ' + passed + ' passed',
      reportPath ? 'RUVI: click to open the last report' : 'RUVI: see the output for details',
    );
    if (reportPath) status.command = 'ruvi.openReport';
    const summary =
      failed > 0
        ? 'RUVI: ' + passed + ' passed, ' + failed + ' failed — ' + focus.name
        : exitFailed
          ? 'RUVI: the run failed (exit code ' + exitCode + ')' + (res.stderr.trim() ? ' — ' + res.stderr.trim().split('\n')[0] : '')
          : 'RUVI: ' + passed + ' passed';
    const buttons = [];
    if (reportPath) buttons.push('Open report');
    buttons.push('Show output');
    const show = failed > 0 || exitFailed ? vscode.window.showErrorMessage : vscode.window.showInformationMessage;
    const choice = await show(summary, ...buttons);
    if (choice === 'Open report' && reportPath) vscode.env.openExternal(vscode.Uri.file(reportPath));
    if (choice === 'Show output') output.show(true);
  }

  context.subscriptions.push(
    diag,
    output,
    status,
    vscode.commands.registerCommand('ruvi.runTest', (uri) => runTest([], uri && uri.fsPath)),
    vscode.commands.registerCommand('ruvi.runTestHeal', (uri) => runTest(['--heal'], uri && uri.fsPath)),
    vscode.commands.registerCommand('ruvi.dryRunTest', (uri) => runTest(['--dry-run'], uri && uri.fsPath)),
    vscode.commands.registerCommand('ruvi.runChanged', () => runTest(['--changed'])),
    vscode.commands.registerCommand('ruvi.openReport', () => {
      if (lastReport) vscode.env.openExternal(vscode.Uri.file(lastReport));
      else vscode.window.showInformationMessage('RUVI: run a test first. The report opens after a run.');
    }),
    vscode.languages.registerCodeLensProvider(
      [{ pattern: '**/*.yaml' }, { pattern: '**/*.yml' }],
      {
        provideCodeLenses(document) {
          const text = document.getText();
          if (!/^platform:/m.test(text) || !/^steps:/m.test(text)) return [];
          const top = new vscode.Range(0, 0, 0, 0);
          return [
            new vscode.CodeLens(top, { title: '$(play) Run test', command: 'ruvi.runTest', arguments: [document.uri] }),
            new vscode.CodeLens(top, { title: '$(beaker) Dry run', command: 'ruvi.dryRunTest', arguments: [document.uri] }),
            new vscode.CodeLens(top, { title: '$(wrench) Run with heal', command: 'ruvi.runTestHeal', arguments: [document.uri] }),
          ];
        },
      },
    ),
  );
}

function deactivate() {}

module.exports = {
  activate,
  deactivate,
  parseRunJson,
  stepTokens,
  findStepLine,
  buildDiagnostics,
  hasRunFailure,
  resolveCli,
  execCli,
};
