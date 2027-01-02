import readline from 'node:readline';
import { createRequire } from 'node:module';
import path from 'node:path';
import { aiStatus, errorText } from './ai.js';
import { diagnoseSavedRun, formatDiagnosis } from './diagnose.js';
import { explore, exploreTarget } from './explore.js';
import { generateTest } from './generate.js';
import { createRegression, reproduceBug, verifyBetween, verifyLastFailure } from './regression.js';
import { runTestFile } from './runner.js';
import { isHttpUrl, isInside } from './security.js';
import { defaultTestsDir, findTestFiles, loadSpec } from './spec.js';
import type { BrowserName, Platform, RunResult, ViewportConfig } from './types.js';
import { parseBrowserList, parseViewport } from './viewports.js';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, any>;
}

const VERSION: string = createRequire(import.meta.url)('../../package.json').version;

const TOOLS = [
  {
    name: 'ruvi_list_tests',
    description: 'List the YAML and plain-English (.txt) tests that RUVI can run.',
    inputSchema: {
      type: 'object',
      properties: { dir: { type: 'string', description: 'Tests folder. Default: auto-detected tests folder.' } },
    },
  },
  {
    name: 'ruvi_run_test',
    description: 'Run one RUVI YAML or plain-English (.txt) test and return the result with a link to the HTML report. Set dry_run=true to simulate without a browser or AI model.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Path to the .yaml, .yml or .txt test file.' },
        profile: { type: 'string', description: 'Environment profile. Defaults to RUVI_PROFILE.' },
        dry_run: { type: 'boolean' },
        headed: { type: 'boolean', description: 'Show the browser window (web and Electron).' },
        video: { type: 'boolean', description: 'Record a WebM video (web and Electron).' },
        heal: { type: 'boolean', description: 'Let the AI model repair failed selectors (web and Electron).' },
        cache: { type: 'boolean', description: 'Replay saved queries when the test and settings match. Off by default.' },
      },
      required: ['file'],
    },
  },
  {
    name: 'ruvi_generate_test',
    description: 'Generate a YAML web test from a URL and a plain-English brief. Needs a vision model (Ollama or any OpenAI-compatible API).',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        brief: { type: 'string' },
        out: { type: 'string', description: 'Output YAML path. Default: tests/<slug>.yaml' },
        name: { type: 'string' },
        headed: { type: 'boolean' },
      },
      required: ['url'],
    },
  },
  {
    name: 'ruvi_explore',
    description: 'Run an exploratory bug-bash session: plan test cases from a brief, run them against the app, triage failures, and write a bug report with screenshots. Needs a vision model unless dry_run=true.',
    inputSchema: {
      type: 'object',
      properties: {
        brief: { type: 'string', description: 'What to explore, for example "Buy a product and check out".' },
        target: { type: 'string', description: 'URL for web, executable for Electron, app id for Android, bundle id for iOS, app path for desktop.' },
        platform: { type: 'string', enum: ['web', 'electron', 'android', 'ios', 'desktop'] },
        max_cases: { type: 'number' },
        max_steps: { type: 'number' },
        save_tests: { type: 'boolean', description: 'Save each explored case as a YAML test.' },
        dry_run: { type: 'boolean' },
      },
      required: ['brief'],
    },
  },
  {
    name: 'ruvi_model_status',
    description: 'Show which AI model RUVI uses and whether a local Ollama server is running.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'ruvi_verify',
    description:
      'Verify a fix. Rerun the exact test that failed last (last_failure=true, the default), or run tests affected by a git diff between before and after refs. Reports whether the fix holds, the diagnosis, and any saved regression test.',
    inputSchema: {
      type: 'object',
      properties: {
        last_failure: { type: 'boolean', description: 'Verify against .ruvi/last-failure.json. Default true when before/after are not given.' },
        before: { type: 'string', description: 'Git ref before the change (use with after).' },
        after: { type: 'string', description: 'Git ref after the change (use with before).' },
        dir: { type: 'string', description: 'Tests folder for before/after verification.' },
        headed: { type: 'boolean' },
        trace: { type: 'boolean' },
        browser: { type: 'string', enum: ['chromium', 'firefox', 'webkit'] },
        viewport: { type: 'string', description: 'desktop, tablet, phone, or WIDTHxHEIGHT.' },
        profile: { type: 'string', description: 'Environment profile from .ruvi/config.yaml.' },
        diagnose: { type: 'boolean', description: 'Use the AI model for failure diagnosis.' },
      },
    },
  },
  {
    name: 'ruvi_reproduce',
    description: 'Reproduce a bug discovered by ruvi_explore by running its saved case again. Returns whether the bug still reproduces and the failure diagnosis.',
    inputSchema: {
      type: 'object',
      properties: {
        bug_id: { type: 'string', description: 'Bug id from explore, for example BUG-12.' },
        explore_id: { type: 'string', description: 'Explore session id. Default: newest explore that contains the bug.' },
        headed: { type: 'boolean' },
        trace: { type: 'boolean' },
        browser: { type: 'string', enum: ['chromium', 'firefox', 'webkit'] },
        viewport: { type: 'string' },
        profile: { type: 'string' },
      },
      required: ['bug_id'],
    },
  },
  {
    name: 'ruvi_regression_create',
    description: 'Convert a bug discovered by ruvi_explore into a permanent YAML regression test and (by default) run it to verify that it reproduces the bug.',
    inputSchema: {
      type: 'object',
      properties: {
        bug_id: { type: 'string', description: 'Bug id from explore, for example BUG-12.' },
        explore_id: { type: 'string' },
        run: { type: 'boolean', description: 'Run the saved test to verify reproduction. Default true.' },
        force: { type: 'boolean', description: 'Overwrite an existing regression test for this bug.' },
        headed: { type: 'boolean' },
        trace: { type: 'boolean' },
        browser: { type: 'string', enum: ['chromium', 'firefox', 'webkit'] },
        viewport: { type: 'string' },
        profile: { type: 'string' },
      },
      required: ['bug_id'],
    },
  },
  {
    name: 'ruvi_diagnose',
    description: 'Diagnose a failed run with evidence and suggested fixes. Uses a configured AI model when available (return the local rule-based diagnosis otherwise).',
    inputSchema: {
      type: 'object',
      properties: {
        run: { type: 'string', description: 'Run id, folder, or latest / latest-failed. Default: latest-failed.' },
        ai: { type: 'boolean', description: 'Use a configured AI model. Default true.' },
      },
    },
  },
];

function runSummary(run: RunResult, cwd: string): string {
  const lines: string[] = [];
  lines.push(`${run.status.toUpperCase()} ${run.name} (${run.platform}${run.browser ? `, ${run.browser}` : ''}${run.dryRun ? ', dry run' : ''}) in ${run.durationMs} ms`);
  lines.push(`Report: ${path.join(cwd, 'runs', run.id, 'report.html')}`);
  if (run.profile) lines.push(`Profile: ${run.profile}`);
  if (run.video) lines.push(`Video: ${path.join(cwd, 'runs', run.id, run.video)}`);
  if (run.trace) lines.push(`Trace: ${path.join(cwd, 'runs', run.id, run.trace)} (open with: ruvi trace ${run.id})`);
  if (run.error) lines.push(`Run error: ${run.error}`);
  for (const s of run.steps) {
    const mark = s.status === 'passed' ? 'PASS' : s.status === 'failed' ? 'FAIL' : 'SKIP';
    const extra = [s.cached ? 'cached' : '', s.healed ? `healed ${s.healed.from} -> ${s.healed.to}` : '', s.error ?? s.detail ?? '']
      .filter(Boolean)
      .join(' — ');
    lines.push(`${s.index}. [${mark}] ${s.title}${extra ? ` — ${extra}` : ''}`);
  }
  if (run.diagnosis) {
    lines.push(formatDiagnosis(run.diagnosis));
  }
  if (run.aiUsage && run.aiUsage.calls > 0) {
    lines.push(`AI usage: ${run.aiUsage.calls} call(s), ${run.aiUsage.durationMs} ms, est. $${run.aiUsage.estimatedCostUsd.toFixed(6)}`);
  }
  if (run.queries && Object.keys(run.queries).length > 0) {
    lines.push(`Queries: ${JSON.stringify(run.queries)}`);
  }
  return lines.join('\n');
}

function workflowOptions(args: Record<string, any>): {
  headed: boolean;
  trace: boolean;
  browser?: BrowserName;
  viewport?: ViewportConfig;
  profile?: string;
  diagnose: boolean;
} {
  const headed = !!args.headed;
  const trace = !!args.trace;
  const diagnose = !!args.diagnose;
  let browser: BrowserName | undefined;
  if (typeof args.browser === 'string' && args.browser.trim()) {
    const list = parseBrowserList(args.browser);
    if (list.length !== 1) throw new Error('Use one browser for this tool: chromium, firefox, or webkit.');
    browser = list[0];
  }
  const viewport = typeof args.viewport === 'string' && args.viewport.trim() ? parseViewport(args.viewport) : undefined;
  const profile = typeof args.profile === 'string' && args.profile.trim() ? args.profile.trim() : undefined;
  return {
    headed,
    trace,
    ...(browser ? { browser } : {}),
    ...(viewport ? { viewport } : {}),
    ...(profile ? { profile } : {}),
    diagnose,
  };
}

async function callTool(name: string, args: Record<string, any>, cwd: string): Promise<string> {
  const testsDir = defaultTestsDir(cwd);
  switch (name) {
    case 'ruvi_list_tests': {
      const dir = path.resolve(cwd, typeof args.dir === 'string' && args.dir ? args.dir : testsDir);
      if (!isInside(cwd, dir)) throw new Error('"dir" must be inside the project folder.');
      const files = findTestFiles(dir);
      if (files.length === 0) return `No tests found in ${dir}.`;
      const lines = [`Tests in ${dir}:`];
      for (const file of files) {
        const rel = path.relative(cwd, file);
        try {
          const spec = loadSpec(file, undefined, cwd);
          lines.push(`- ${spec.name} (${spec.platform}) — ${rel}`);
        } catch (err) {
          lines.push(`- INVALID ${rel}: ${errorText(err)}`);
        }
      }
      return lines.join('\n');
    }
    case 'ruvi_run_test': {
      if (typeof args.file !== 'string' || !args.file) throw new Error('"file" is required.');
      const file = path.resolve(cwd, args.file);
      if (!isInside(cwd, file) || !/\.(ya?ml|txt)$/i.test(file)) {
        throw new Error('"file" must be a .yaml or .txt test file inside the project folder.');
      }
      const { spec, runs } = await runTestFile(file, {
        cwd,
        profile: typeof args.profile === 'string' ? args.profile.trim() || undefined : undefined,
        dryRun: !!args.dry_run,
        headed: !!args.headed,
        video: !!args.video,
        heal: !!args.heal,
        ...(typeof args.cache === 'boolean' ? { cache: args.cache } : {}),
      });
      if (runs.length === 1) return runSummary(runs[0], cwd);
      const failed = runs.filter((r) => r.status !== 'passed');
      const lines = [
        `${failed.length > 0 ? 'FAILED' : 'PASSED'} ${spec.name} — ${runs.length - failed.length}/${runs.length} case(s) passed${args.dry_run ? ' (dry run)' : ''}`,
      ];
      for (const run of runs) lines.push('', runSummary(run, cwd));
      return lines.join('\n');
    }
    case 'ruvi_generate_test': {
      if (typeof args.url !== 'string' || !args.url) throw new Error('"url" is required.');
      if (!isHttpUrl(args.url)) throw new Error('"url" must start with http:// or https://.');
      if (args.out !== undefined) {
        if (typeof args.out !== 'string' || !args.out.trim()) {
          throw new Error('"out" must be a .yaml path inside the tests folder.');
        }
        const outFile = path.isAbsolute(args.out) ? args.out : path.resolve(cwd, args.out);
        if (!isInside(testsDir, outFile) || !/\.ya?ml$/i.test(outFile)) {
          throw new Error('"out" must be a .yaml file inside the tests folder.');
        }
      }
      const res = await generateTest({
        url: args.url,
        brief: typeof args.brief === 'string' ? args.brief : undefined,
        out: typeof args.out === 'string' ? args.out : undefined,
        name: typeof args.name === 'string' ? args.name : undefined,
        headed: !!args.headed,
        cwd,
        testsDir: path.relative(cwd, testsDir) || '.',
        confineOutTo: testsDir,
      });
      return `Created ${res.file} (${res.steps.length} steps, model ${res.model}).\nName: ${res.name}`;
    }
    case 'ruvi_explore': {
      if (typeof args.brief !== 'string' || !args.brief.trim()) throw new Error('"brief" is required.');
      const platform = (typeof args.platform === 'string' ? args.platform : 'web') as Platform;
      if (!['web', 'android', 'ios', 'desktop', 'electron'].includes(platform)) {
        throw new Error('"platform" must be web, android, ios, desktop, or electron.');
      }
      if (platform === 'web') {
        if (typeof args.target !== 'string' || !args.target.trim()) throw new Error('"target" URL is required for web explore.');
        if (!isHttpUrl(args.target)) throw new Error('"target" must start with http:// or https://.');
      }
      const target = exploreTarget(platform, typeof args.target === 'string' ? args.target : undefined);
      const result = await explore({
        platform,
        target,
        brief: args.brief,
        maxCases: typeof args.max_cases === 'number' ? args.max_cases : undefined,
        maxSteps: typeof args.max_steps === 'number' ? args.max_steps : undefined,
        saveTests: !!args.save_tests,
        dryRun: !!args.dry_run,
        cwd,
      });
      const lines: string[] = [];
      lines.push(`Explore ${result.status.toUpperCase()}${result.dryRun ? ' (dry run)' : ''} — ${result.cases.length} case(s), ${result.bugs.length} bug(s) in ${result.durationMs} ms`);
      lines.push(`Report: ${path.join(cwd, 'explores', result.id, 'report.html')}`);
      lines.push(`Markdown: ${path.join(cwd, 'explores', result.id, 'report.md')}`);
      if (result.error) lines.push(`Error: ${result.error}`);
      for (const bug of result.bugs) {
        lines.push(`${bug.id} [${bug.severity}] ${bug.title} — expected: ${bug.expected} — actual: ${bug.actual}`);
      }
      for (const c of result.cases) {
        lines.push(`- [${c.status}] ${c.title}${c.bugId ? ` (${c.bugId})` : ''}${c.savedTest ? ` — saved as ${c.savedTest}` : ''}`);
      }
      return lines.join('\n');
    }
    case 'ruvi_model_status': {
      const status = await aiStatus();
      return JSON.stringify(status, null, 2);
    }
    case 'ruvi_verify': {
      const opts = workflowOptions(args);
      const before = typeof args.before === 'string' ? args.before.trim() : '';
      const after = typeof args.after === 'string' ? args.after.trim() : '';
      if (before || after) {
        if (!before || !after) throw new Error('Pass both "before" and "after" git refs for diff verification.');
        let inputs: string[] | undefined;
        if (typeof args.dir === 'string' && args.dir.trim()) {
          const dir = path.resolve(cwd, args.dir);
          if (!isInside(cwd, dir)) throw new Error('"dir" must be inside the project folder.');
          inputs = [dir];
        }
        const res = await verifyBetween(cwd, before, after, { ...opts, inputs });
        const lines = [res.summary];
        for (const run of res.runs ?? []) lines.push('', runSummary(run, cwd));
        return lines.join('\n');
      }
      const res = await verifyLastFailure(cwd, opts);
      const lines = [res.summary];
      if (res.regression) lines.push(`Regression test: ${res.regression}`);
      if (res.bugId) lines.push(`Bug: ${res.bugId}`);
      if (res.run) lines.push('', runSummary(res.run, cwd));
      return lines.join('\n');
    }
    case 'ruvi_reproduce': {
      if (typeof args.bug_id !== 'string' || !args.bug_id.trim()) throw new Error('"bug_id" is required.');
      const opts = workflowOptions(args);
      const res = await reproduceBug(cwd, args.bug_id, {
        ...opts,
        exploreId: typeof args.explore_id === 'string' ? args.explore_id : undefined,
      });
      const lines = [
        `${res.reproduced ? 'REPRODUCED' : 'NOT REPRODUCED'} ${res.bugId}: ${res.bugTitle}`,
        ...(res.reproductionReason ? [`Reason: ${res.reproductionReason}.`] : []),
        `Explore: ${res.exploreId}`,
        `Test: ${res.file}`,
        '',
        runSummary(res.run, cwd),
      ];
      return lines.join('\n');
    }
    case 'ruvi_regression_create': {
      if (typeof args.bug_id !== 'string' || !args.bug_id.trim()) throw new Error('"bug_id" is required.');
      const opts = workflowOptions(args);
      const res = await createRegression(cwd, args.bug_id, {
        ...opts,
        exploreId: typeof args.explore_id === 'string' ? args.explore_id : undefined,
        run: args.run !== false,
        force: !!args.force,
      });
      const lines: string[] = [];
      lines.push(`${res.created ? 'Created' : 'Existing'} regression test: ${res.file}`);
      lines.push(`Bug: ${res.record.bugId} — ${res.record.title}`);
      if (res.created && res.run) {
        lines.push(
          res.reproduced === true
            ? 'VERIFIED — the regression test reproduces the bug (it fails as expected).'
            : res.reproduced === false
              ? res.reproductionReason
                ? `NOT REPRODUCED — ${res.reproductionReason}.`
                : 'NOT REPRODUCED — the regression test passed, so the bug may already be fixed.'
              : 'Saved without running the test.',
        );
        lines.push('', runSummary(res.run, cwd));
      } else if (!res.created && res.reproduced === false) {
        lines.push(`NOT REPRODUCED — ${res.reproductionReason ?? 'the previous test passed'}. Use force=true to retry.`);
      } else if (!res.created && res.record.verified) {
        lines.push('This regression test is marked verified (the fix passed it). Use force=true to rebuild it from the explore case.');
      } else if (!res.created) {
        lines.push('Use force=true to rebuild the regression test from the explore case.');
      }
      return lines.join('\n');
    }
    case 'ruvi_diagnose': {
      const selector = typeof args.run === 'string' && args.run.trim() ? args.run.trim() : 'latest-failed';
      const res = await diagnoseSavedRun(cwd, selector, { useAi: args.ai !== false });
      const lines = [formatDiagnosis(res.diagnosis)];
      lines.push(`Run: ${res.run.id} (${res.run.status})`);
      if (res.updated) lines.push(`Report: ${path.join(cwd, 'runs', res.run.id, 'report.html')}`);
      return lines.join('\n');
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

/** Minimal MCP server over stdio (newline-delimited JSON-RPC 2.0). */
export async function startMcpServer(cwd = process.cwd()): Promise<void> {
  const send = (msg: unknown) => {
    process.stdout.write(`${JSON.stringify(msg)}\n`);
  };
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const handleLine = async (line: string): Promise<void> => {
    const text = line.trim();
    if (!text) return;
    let req: JsonRpcRequest;
    try {
      req = JSON.parse(text);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    const id = req.id;
    const isNotification = id === undefined || id === null;
    try {
      switch (req.method) {
        case 'initialize':
          send({
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: req.params?.protocolVersion ?? '2024-11-05',
              capabilities: { tools: {} },
              serverInfo: { name: 'ruvi', version: VERSION },
            },
          });
          return;
        case 'notifications/initialized':
        case 'notifications/cancelled':
          return;
        case 'ping':
          if (!isNotification) send({ jsonrpc: '2.0', id, result: {} });
          return;
        case 'tools/list':
          send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
          return;
        case 'tools/call': {
          const name = req.params?.name;
          const args = (req.params?.arguments ?? {}) as Record<string, any>;
          try {
            const textOut = await callTool(String(name), args, cwd);
            send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: textOut }] } });
          } catch (err) {
            send({
              jsonrpc: '2.0',
              id,
              result: { content: [{ type: 'text', text: `Error: ${errorText(err)}` }], isError: true },
            });
          }
          return;
        }
        default:
          if (!isNotification) {
            send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${req.method}` } });
          }
      }
    } catch (err) {
      if (!isNotification) {
        send({ jsonrpc: '2.0', id, error: { code: -32603, message: errorText(err) } });
      }
    }
  };
  // Handle requests in order, one at a time.
  let chain: Promise<void> = Promise.resolve();
  rl.on('line', (line) => {
    chain = chain.then(() => handleLine(line)).catch(() => undefined);
  });
  // Keep the process alive until stdin closes.
  await new Promise<void>((resolve) => rl.on('close', () => resolve()));
}
