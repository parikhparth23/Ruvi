#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { affectedTests, compareFiles, selectAffectedTests, testCandidates } from './core/affected.js';
import { affectedTestsWithAi, type AiAffectedResult } from './core/ai-select.js';
import { aiStatus, errorText, familyForModel, fetchOllamaModels, ollamaBase } from './core/ai.js';
import { clusterRuns, formatClusters, loadRunResult } from './core/cluster.js';
import { clearCache } from './core/cache.js';
import { dataFile, generateFakeData, writeData } from './core/data.js';
import { runDemo } from './core/demo.js';
import { diagnoseSavedRun, formatDiagnosis } from './core/diagnose.js';
import { engineInstallHint, findAdbPath, hasEngine, midsceneEngines } from './drivers/util.js';
import { buildBugExports, createGithubIssues, createLinearIssues, githubIssuePayload, linearConfig, linearIssueVariables, writeBugExports } from './core/bug-export.js';
import { buildPrComment, postPrComment, postSlack, slackRunText } from './core/ci.js';
import { loadDotEnv, upsertEnvFile } from './core/env.js';
import { explore, exploreTarget, findExploreResults, type ExploreResult } from './core/explore.js';
import { generateTest } from './core/generate.js';
import { addQuarantine, isQuarantined, loadQuarantine, removeQuarantine, scanFlaky, testStats } from './core/health.js';
import { startInbox } from './core/inbox.js';
import { initProject } from './core/init.js';
import { addKnowledge, clearKnowledge, knowledgeFile, listKnowledge } from './core/knowledge.js';
import { addMemory, clearMemory, forgetMemory, loadMemory, memoryFile } from './core/memory.js';
import { providerStatus } from './core/providers.js';
import { exportToPlaywright } from './core/playwright-export.js';
import { activateProfile, applyProfile } from './core/profiles.js';
import { toMaestroFlow } from './core/maestro.js';
import { startMcpServer } from './core/mcp.js';
import { recordFlow } from './core/record.js';
import { createRegression, reproduceBug, verifyBetween, verifyLastFailure } from './core/regression.js';
import { renderJunit } from './core/report.js';
import { runSpec } from './core/runner.js';
import { PLATFORMS, defaultTestsDir, expandSpecCases, findTestFiles, loadSpec, normalizeLocale, normalizeTimezone } from './core/spec.js';
import type { BrowserName, Platform, RunResult, StepResult, ViewportConfig } from './core/types.js';
import { parseBrowserList, parseViewport, parseViewportList } from './core/viewports.js';
import { diffSnapshots, listWatchFiles } from './core/watch.js';
import { startServer } from './server/server.js';

const VERSION: string = createRequire(import.meta.url)('../package.json').version;

function takeFlag(args: string[], name: string): boolean {
  const i = args.indexOf(name);
  if (i >= 0) {
    args.splice(i, 1);
    return true;
  }
  return false;
}

function takeOption(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i >= 0) {
    const value = args[i + 1];
    if (value === undefined || (value.startsWith('-') && value !== '-')) {
      throw new Error(`${name} needs a value.`);
    }
    args.splice(i, 2);
    return value;
  }
  return undefined;
}

function positiveInt(text: string | undefined, fallback: number): number {
  const n = Number(text);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function hasCommand(cmd: string, args: string[] = ['--version']): boolean {
  try {
    const res = spawnSync(cmd, args, { stdio: 'ignore', timeout: 8000 });
    return res.status === 0;
  } catch {
    return false;
  }
}

function stepLine(sr: StepResult): string {
  const mark = sr.status === 'passed' ? 'PASS' : sr.status === 'failed' ? 'FAIL' : 'SKIP';
  const parts: string[] = [];
  if (sr.cached) parts.push('cached');
  if (sr.healed) parts.push(`healed: ${sr.healed.from} → ${sr.healed.to}`);
  else if (sr.detail) parts.push(sr.detail);
  const extra = parts.length > 0 ? ` — ${parts.join(' · ')}` : '';
  let line = `  [${mark}] ${sr.index}. ${sr.title} (${sr.ms} ms)${extra}`;
  if (sr.error) line += `\n         ${sr.error}`;
  return line;
}

async function doctor(): Promise<void> {
  console.log('RUVI doctor\n');
  let problems = 0;
  const report = (label: string, state: boolean | undefined, hint: string) => {
    const tag = state === true ? '[ ok ]' : state === false ? '[FAIL]' : '[ -- ]';
    console.log(`${tag} ${label}${state === true ? '' : ` — ${hint}`}`);
    if (state === false) problems++;
  };

  const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
  const nodeOk =
    (nodeMajor === 20 && nodeMinor >= 19) || (nodeMajor === 22 && nodeMinor >= 12) || nodeMajor >= 24;
  report('Node.js (^20.19 || ^22.12 || >=24)', nodeOk, `found ${process.versions.node}`);
  console.log(`       platform: ${process.platform} ${process.arch}`);

  let chromiumOk: boolean | undefined;
  try {
    const { chromium } = await import('playwright');
    chromiumOk = fs.existsSync(chromium.executablePath());
  } catch {
    chromiumOk = false;
  }
  report(
    'Playwright Chromium (web and Electron tests)',
    chromiumOk,
    'run: npx playwright install chromium',
  );
  for (const [name, label] of [['firefox', 'Firefox'], ['webkit', 'WebKit']] as const) {
    let ok: boolean | undefined;
    try {
      const pw = await import('playwright');
      ok = fs.existsSync(pw[name].executablePath());
    } catch {
      ok = false;
    }
    report(
      `Playwright ${label} (optional cross-browser tests)`,
      ok ? true : undefined,
      `run: npx playwright install ${name}`,
    );
  }

  for (const [name, entry] of Object.entries(midsceneEngines)) {
    const label = `AI engine ${name}`;
    try {
      if (!hasEngine(entry)) {
        report(label, undefined, `optional, install with ${engineInstallHint(name)}`);
        continue;
      }
      // Check the actual Playwright entry and its peers. Avoid initializing native device SDKs.
      if (name === '@midscene/web') await import(entry);
      report(label, true, '');
    } catch (err) {
      report(label, false, String(err).split('\n')[0]);
    }
  }

  const adbPath = findAdbPath();
  report(
    'adb (Android devices and emulators)',
    adbPath ? true : undefined,
    'install Android SDK platform-tools (set ANDROID_HOME or add adb to PATH)',
  );
  if (adbPath) console.log(`       adb: ${adbPath}`);
  if (process.platform === 'darwin') {
    report('xcrun (iOS simulators via WebDriverAgent)', hasCommand('xcrun', ['--version']) ? true : undefined, 'install Xcode and its command line tools');
  } else {
    report('iOS simulators (macOS only)', undefined, 'iOS tests need a Mac with Xcode and a running WebDriverAgent');
  }

  const status = await aiStatus();
  report(
    'AI model (AI steps, explore, generate, heal)',
    status.configured ? true : undefined,
    status.hint,
  );
  if (status.configured) {
    console.log(
      `       model: ${status.model} (${status.provider}${status.family ? `, family: ${status.family}` : ''}) → ${status.baseUrl}`,
    );
  }
  report(
    'Local Ollama server (optional)',
    status.ollama.running ? true : undefined,
    'install from https://ollama.com/download, then run: ollama pull qwen3-vl:8b-instruct',
  );
  if (status.ollama.running) {
    console.log(
      `       models: ${status.ollama.models.length > 0 ? status.ollama.models.join(', ') : '(none yet)'} — recommended: ${status.ollama.recommended}`,
    );
  }

  const testsDir = defaultTestsDir();
  const hasTests = fs.existsSync(testsDir);
  console.log(`[ -- ] Tests folder: ${testsDir}${hasTests ? '' : ' (does not exist yet — run "ruvi init")'}`);
  const providers = providerStatus();
  if (providers.missing.length > 0) {
    report(
      `Email/SMS provider settings (missing: ${providers.missing.join(', ')})`,
      false,
      'set the missing variables in .env, or remove RUVI_EMAIL_PROVIDER / RUVI_SMS_PROVIDER',
    );
  } else {
    console.log(`[ -- ] Email provider: ${providers.email} · SMS provider: ${providers.sms}`);
  }

  console.log('');
  if (problems === 0) {
    console.log('Core checks passed. AI steps need the platform adapter and a vision model.');
    console.log('Video recording uses the ffmpeg that ships with Playwright. "explore", "generate", and "heal" need a vision model.');
  } else {
    console.log(`${problems} check(s) failed. Fix them, then run "ruvi doctor" again.`);
    process.exitCode = 1;
  }
}

function list(args: string[]): void {
  const dir = path.resolve(args[0] ?? defaultTestsDir());
  const files = findTestFiles(dir);
  if (files.length === 0) {
    console.log(`No tests found in ${dir}.`);
    return;
  }
  console.log(`Tests in ${dir}:\n`);
  for (const file of files) {
    const rel = path.relative(process.cwd(), file);
    try {
      const spec = loadSpec(file);
      console.log(`  ${spec.platform.padEnd(8)} ${spec.name}  (${rel})`);
    } catch (err) {
      console.log(`  invalid  ${rel}\n           ${(err as Error).message}`);
    }
  }
}

interface RunFlags {
  dryRun: boolean;
  headed: boolean;
  noCache: boolean;
  forceCache: boolean;
  json: boolean;
  video: boolean;
  heal: boolean;
  visualNote: boolean;
  updateBaselines: boolean;
  requireBaselines: boolean;
  changed: boolean;
  base: string;
  parallel: number;
  retries: number;
  junit?: string;
  shard?: { index: number; total: number };
  includeQuarantined: boolean;
  slack?: string;
  pr?: string;
  prComment: boolean;
  ai: boolean;
  tags?: string[];
  browsers?: BrowserName[];
  viewports?: ViewportConfig[];
  trace: boolean;
  diagnose: boolean;
  profile?: string;
  locale?: string;
  locales?: string[];
  timezone?: string;
}

function parseShard(value: string | undefined): RunFlags['shard'] {
  if (value === undefined) return undefined;
  const m = value.match(/^(\d+)\/(\d+)$/);
  const index = m ? Number(m[1]) : 0;
  const total = m ? Number(m[2]) : 0;
  if (!m || !Number.isSafeInteger(index) || !Number.isSafeInteger(total) || index < 1 || total < 1 || index > total) {
    throw new Error(`--shard needs N/M, for example --shard 1/3 (with 1 <= N <= M). Got: ${value}`);
  }
  return { index, total };
}

// Preserve the declared platform in machine-readable validation failures
// even when an invalid step prevents constructing a full TestSpec.
function declaredPlatform(file: string): Platform {
  if (/\.ya?ml$/i.test(file)) {
    try {
      const platform = parseYaml(fs.readFileSync(file, 'utf8'))?.platform;
      if (PLATFORMS.includes(platform)) return platform;
    } catch {
      // Missing files and invalid YAML have no readable platform.
    }
  }
  return 'web';
}

function writeJunit(results: RunResult[], flags: RunFlags): void {
  if (!flags.junit) return;
  const xml = renderJunit(results);
  if (flags.junit === '-') {
    console.log(xml);
  } else {
    const outFile = path.resolve(flags.junit);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, xml);
    if (!flags.json) console.log(`\nJUnit report: ${path.relative(process.cwd(), outFile)}`);
  }
}

async function run(args: string[]): Promise<void> {
  const flags: RunFlags = {
    dryRun: takeFlag(args, '--dry-run'),
    headed: takeFlag(args, '--headed'),
    noCache: takeFlag(args, '--no-cache'),
    forceCache: takeFlag(args, '--cache'),
    json: takeFlag(args, '--json'),
    video: takeFlag(args, '--video'),
    heal: takeFlag(args, '--heal'),
    visualNote: takeFlag(args, '--visual-note'),
    updateBaselines: takeFlag(args, '--update-baselines'),
    requireBaselines: takeFlag(args, '--require-baselines'),
    changed: takeFlag(args, '--changed'),
    base: takeOption(args, '--base') ?? process.env.RUVI_BASE_REF ?? 'HEAD',
    parallel: positiveInt(takeOption(args, '--parallel'), 1),
    retries: positiveInt(takeOption(args, '--retries'), 0),
    junit: takeOption(args, '--junit'),
    shard: parseShard(takeOption(args, '--shard')),
    includeQuarantined: takeFlag(args, '--include-quarantined'),
    slack: takeOption(args, '--slack'),
    pr: takeOption(args, '--pr'),
    prComment: takeFlag(args, '--pr-comment'),
    ai: takeFlag(args, '--ai'),
    tags: (() => {
      const raw = takeOption(args, '--tags') ?? takeOption(args, '--tag');
      if (raw === undefined) return undefined;
      const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
      if (list.length === 0) throw new Error('--tags needs at least one tag, for example --tags smoke,checkout.');
      return [...new Set(list)];
    })(),
    browsers: (() => {
      const raw = takeOption(args, '--browser');
      return raw === undefined ? undefined : parseBrowserList(raw);
    })(),
    viewports: (() => {
      const single = takeOption(args, '--viewport');
      const many = takeOption(args, '--viewports');
      if (single !== undefined && many !== undefined) throw new Error('Use --viewport (one) or --viewports (a list), not both.');
      if (many !== undefined) return parseViewportList(many);
      if (single !== undefined) return [parseViewport(single)];
      return undefined;
    })(),
    trace: takeFlag(args, '--trace'),
    diagnose: takeFlag(args, '--diagnose'),
    profile: takeOption(args, '--profile'),
    locale: (() => {
      const raw = takeOption(args, '--locale');
      return raw === undefined ? undefined : normalizeLocale(raw, '--locale');
    })(),
    locales: (() => {
      const raw = takeOption(args, '--locales');
      if (raw === undefined) return undefined;
      const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
      if (list.length === 0) throw new Error('--locales needs at least one locale, for example --locales de-DE,ar-SA.');
      return [...new Set(list.map((l) => normalizeLocale(l, '--locales')))];
    })(),
    timezone: (() => {
      const raw = takeOption(args, '--timezone');
      return raw === undefined ? undefined : normalizeTimezone(raw, '--timezone');
    })(),
  };
  if (takeFlag(args, '--no-visual-note') && flags.visualNote) {
    throw new Error('Use either --visual-note or --no-visual-note.');
  }
  if (flags.ai && !flags.changed) {
    throw new Error('--ai works with --changed: ruvi run --changed --ai (it lets the AI model pick tests for the git diff).');
  }
  if (flags.ai && flags.shard) {
    throw new Error('--ai cannot be combined with --shard: AI selection can pick different tests in each CI job, so tests could be skipped or run twice. Use --changed without --ai for sharded runs.');
  }
  if (flags.junit && flags.junit !== '-' && !/\.xml$/i.test(flags.junit)) {
    throw new Error(`--junit needs a .xml file name or "-" (for standard output). Got: ${flags.junit}`);
  }
  if (flags.json && flags.junit === '-') {
    throw new Error('Only one format can use standard output. Use --json --junit report.xml to save both.');
  }
  // --json and --junit - print only machine-readable output on stdout.
  const quiet = flags.json || flags.junit === '-';
  const note = (line: string) => (quiet ? console.error(line) : console.log(line));
  if (flags.forceCache && flags.noCache) {
    throw new Error('Use --cache or --no-cache, not both.');
  }
  if (flags.forceCache && flags.dryRun) {
    note('[dry run] The replay cache is not used in a dry run.');
  }
  if (flags.locale && flags.locales) {
    throw new Error('Use --locale (one) or --locales (a list), not both.');
  }

  const cwd = process.cwd();
  const activeProfile = activateProfile(cwd, flags.profile);
  // Midscene prints its report path to stdout unless silenced before it loads.
  if (quiet) process.env.MIDSCENE_REPORT_QUIET = 'true';
  try {
  const inputs = args.length > 0 ? args : [defaultTestsDir(cwd)];
  let files: string[];
  if (flags.changed) {
    if (flags.ai && flags.dryRun) note('[dry run] Skipped AI selection. Using file matching only.');
    const affected = flags.ai && !flags.dryRun
      ? await affectedTestsWithAi(flags.base, inputs, cwd)
      : affectedTests(flags.base, inputs, cwd, { sharded: (flags.shard?.total ?? 1) > 1 });
    const aiInfo = 'ai' in affected ? (affected as AiAffectedResult).ai : undefined;
    // Keep invalid candidates in the same manifest as valid ones. Revalidate
    // assigned files in runOneFile so that failures use the normal report path.
    files = [...affected.tests, ...affected.skipped].map((t) => path.resolve(cwd, t.file));
    if (!quiet) {
      console.log(`\nDiff vs ${affected.base}: ${affected.changedFiles.length} changed file(s) → ${files.length} selected test(s)`);
      for (const t of affected.tests) console.log(`  selected ${t.file} — ${t.reasons.join('; ')}`);
      if (aiInfo) {
        console.log(`  selection: ${aiInfo.used ? `AI (${aiInfo.model})` : `file matching${aiInfo.note ? ` — ${aiInfo.note}` : ''}`}`);
      }
    }
    if (files.length === 0) {
      note('No tests are affected by the current diff. Nothing to run.');
      writeJunit([], flags);
      if (flags.json) console.log('[]');
      process.exitCode = 1;
      return;
    }
  } else {
    files = testCandidates(inputs, cwd);
  }
  const quarantine = loadQuarantine(cwd);
  const skippedQuarantined: string[] = [];
  if (quarantine.length > 0) {
    files = files.filter((f) => {
      if (!isQuarantined(cwd, f, quarantine)) return true;
      if (flags.includeQuarantined) return true;
      skippedQuarantined.push(path.relative(cwd, f) || f);
      return false;
    });
    if (!quiet) {
      for (const f of skippedQuarantined) {
        console.log(`\n[QUAR] ${f} is quarantined — skipped (use --include-quarantined to run it).`);
      }
    }
  }
  const quarantinedSet = new Set(files.filter((f) => isQuarantined(cwd, f, quarantine)).map((f) => path.resolve(cwd, f)));

  // Shard the runnable tests. A shard with nothing to run must fail, not pass silently.
  if (flags.shard) {
    const { index, total } = flags.shard;
    const before = files.length;
    // Shard by path only. Score, validation status and locale may vary between workers.
    files = files.sort(compareFiles).filter((_, i) => i % total === index - 1);
    if (!quiet) console.log(`\nShard ${index}/${total}: ${files.length} of ${before} test(s) assigned to this job.`);
    if (files.length === 0) {
      throw new Error(
        `Shard ${index}/${total} has no runnable tests${skippedQuarantined.length > 0 ? ` (${skippedQuarantined.length} quarantined skipped)` : ''}. Use ${Math.max(1, before)} shard(s) or fewer${skippedQuarantined.length > 0 ? ', or add --include-quarantined' : ''}.`,
      );
    }
  }

  if (files.length === 0 && skippedQuarantined.length > 0) {
    if (!quiet) console.log('All selected tests are quarantined. Nothing to run.');
    writeJunit([], flags);
    if (flags.json) console.log('[]');
    return;
  }
  if (files.length === 0) {
    throw new Error(
      'No tests to run. Usage: ruvi run <test.yaml | test.txt | tests-dir> [--dry-run] [--headed] [--video] [--heal] [--cache|--no-cache] [--parallel N] [--retries N] [--junit out.xml] [--json] [--changed]',
    );
  }

  const live = !quiet && flags.parallel === 1;
  const print = (line: string) => {
    if (live) console.log(line);
  };

  interface FileOutcome {
    file: string;
    entries: Array<{ result?: RunResult; error?: string }>;
    logs: string[];
    error?: string;
    skippedTags?: boolean;
  }
  const runOneFile = async (file: string): Promise<FileOutcome> => {
    const logs: string[] = [];
    const say = (line: string) => {
      logs.push(line);
      print(line);
    };
    let baseSpec;
    try {
      baseSpec = loadSpec(file);
    } catch (err) {
      const msg = errorText(err);
      say(`\n[FAIL] ${file}`);
      say(`         ${msg}`);
      if (quiet) console.error(`[FAIL] ${path.relative(cwd, file)} — ${msg}`);
      return { file, entries: [], logs, error: msg };
    }

    const cases = expandSpecCases(baseSpec).map((s) => applyProfile(s, activeProfile.profile));
    let selected = cases;
    if (flags.tags && flags.tags.length > 0) {
      const wanted = new Set(flags.tags.map((t) => t.toLowerCase()));
      selected = cases.filter((s) => (s.tags ?? []).some((t) => wanted.has(t.toLowerCase())));
      if (selected.length === 0) {
        say(`\n[SKIP] ${baseSpec.name} — no tags match ${flags.tags.join(', ')}`);
        return { file, entries: [], logs, skippedTags: true };
      }
    }

    const baseVariants: Array<{ spec: typeof baseSpec; browser?: BrowserName; viewport?: ViewportConfig }> = [];
    for (const spec of selected) {
      const isWeb = spec.platform === 'web';
      const isElectron = spec.platform === 'electron';
      let browsers: Array<BrowserName | undefined>;
      if (isWeb) {
        browsers = flags.browsers ?? [spec.browser ?? 'chromium'];
      } else if (isElectron) {
        if (flags.browsers && flags.browsers.some((b) => b !== 'chromium')) {
          throw new Error('Electron tests only support chromium. Remove firefox/webkit from --browser.');
        }
        browsers = ['chromium'];
      } else {
        browsers = [undefined];
      }
      let viewports: Array<ViewportConfig | undefined>;
      if (isWeb) {
        viewports = flags.viewports ?? (spec.target.viewport ? [spec.target.viewport] : [undefined]);
      } else if (isElectron) {
        if (flags.viewports) throw new Error('--viewport and --viewports are only supported for web tests.');
        viewports = [undefined];
      } else {
        viewports = [undefined];
      }
      for (const browser of browsers) {
        for (const viewport of viewports) {
          baseVariants.push({ spec, ...(browser ? { browser } : {}), ...(viewport ? { viewport } : {}) });
        }
      }
    }
    if (flags.locales && baseVariants.some((v) => v.spec.platform !== 'web')) {
      throw new Error('--locales is only supported for web tests. Remove --locales or run web tests only.');
    }
    const variants: Array<{ spec: typeof baseSpec; browser?: BrowserName; viewport?: ViewportConfig; locale?: string }> =
      flags.locales
        ? baseVariants.flatMap((v) => flags.locales!.map((locale) => ({ ...v, locale })))
        : baseVariants;

    const entries: FileOutcome['entries'] = [];
    for (const variant of variants) {
      const spec = variant.spec;
      const tags = [
        flags.dryRun ? 'dry run: steps are simulated' : '',
        flags.video ? 'video' : '',
        flags.heal ? 'heal' : '',
        flags.trace ? 'trace' : '',
        flags.diagnose ? 'AI diagnosis' : '',
      ].filter(Boolean);
      const matrix: string[] = [];
      if (flags.browsers && variant.browser) matrix.push(`browser: ${variant.browser}`);
      if (flags.viewports && variant.viewport) {
        matrix.push(`viewport: ${variant.viewport.name ?? `${variant.viewport.width}x${variant.viewport.height}`}`);
      }
      if (flags.locales && variant.locale) matrix.push(`locale: ${variant.locale}`);
      say(
        `\n> ${spec.name} (${spec.platform})${matrix.length > 0 ? ` [${matrix.join(', ')}]` : ''}${tags.length > 0 ? ` [${tags.join(', ')}]` : ''}`,
      );

      const attempts = 1 + flags.retries;
      let result: RunResult | undefined;
      for (let a = 1; a <= attempts; a++) {
        if (a > 1) say(`  retry ${a - 1}/${attempts - 1}...`);
        try {
          result = await runSpec(spec, {
            cwd,
            dryRun: flags.dryRun,
            headed: flags.headed,
            video: flags.video,
            heal: flags.heal,
            trace: flags.trace,
            diagnose: flags.diagnose,
            ...(variant.browser ? { browser: variant.browser } : {}),
            ...(variant.viewport ? { viewport: variant.viewport } : {}),
            ...(variant.locale ? { locale: variant.locale } : flags.locale ? { locale: flags.locale } : {}),
            ...(flags.timezone ? { timezone: flags.timezone } : {}),
            ...(activeProfile.name ? { profile: activeProfile.name } : {}),
            updateBaselines: flags.updateBaselines,
            visualNote: flags.visualNote,
            requireBaselines: flags.requireBaselines,
            cache: flags.noCache ? false : flags.forceCache ? true : undefined,
            refreshCache: a > 1,
            onStep: (sr) => say(stepLine(sr)),
            onLog: (line) => say(`         · ${line}`),
          });
        } catch (err) {
          const msg = errorText(err);
          say(`  [ERROR] ${msg}`);
          entries.push({ error: msg });
          result = undefined;
          break;
        }
        if (result.status === 'passed') break;
      }
      if (!result) continue;

      const final = result;
      const inQuarantine = quarantinedSet.has(path.resolve(cwd, file));
      const tag = final.status === 'passed' ? 'PASS' : inQuarantine ? 'QUAR' : 'FAIL';
      const videoNote = final.video ? ` — video: runs/${final.id}/${final.video}` : '';
      const traceNote = final.trace ? ` — trace: runs/${final.id}/${final.trace}` : '';
      say(`  [${tag}] ${final.durationMs} ms — report: runs/${final.id}/report.html${videoNote}${traceNote}`);
      if (final.error) say(`         ${final.error}`);
      if (final.diagnosis) {
        say(`         Diagnosis (${final.diagnosis.cause}${final.diagnosis.ai ? ', AI' : ''}): ${final.diagnosis.summary}`);
        for (const suggestion of final.diagnosis.suggestions.slice(0, 2)) say(`         → ${suggestion}`);
      }
      if (!flags.dryRun && final.status === 'failed' && final.aiUsage && final.aiUsage.calls > 0) {
        say(`         AI usage: ${final.aiUsage.calls} call(s), ${final.aiUsage.durationMs} ms, est. $${final.aiUsage.estimatedCostUsd.toFixed(4)}`);
      }
      entries.push({ result: final });
    }
    return { file, entries, logs };
  };

  const outcomes: Array<FileOutcome | undefined> = new Array(files.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= files.length) return;
      outcomes[i] = await runOneFile(files[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(flags.parallel, files.length) }, () => worker()));

  if (!live && !quiet) {
    for (const out of outcomes) {
      for (const line of out?.logs ?? []) console.log(line);
    }
  }

  const results: RunResult[] = [];
  let failed = 0;
  let invalid = 0;
  let quarantinedFailed = 0;
  let skippedTagFiles = 0;
  const invalidResult = (file: string, message: string): RunResult => {
    const rel = path.relative(cwd, file) || file;
    const now = new Date().toISOString();
    return {
      id: '',
      name: path.basename(file).replace(/\.(ya?ml|txt)$/i, '') || rel,
      platform: declaredPlatform(file),
      file: rel,
      status: 'failed',
      dryRun: flags.dryRun,
      startedAt: now,
      endedAt: now,
      durationMs: 0,
      steps: [],
      artifactsDir: '',
      error: message,
    };
  };
  for (let i = 0; i < outcomes.length; i++) {
    const out = outcomes[i];
    if (!out) {
      invalid++;
      results.push(invalidResult(files[i], 'Invalid test'));
      continue;
    }
    if (out.entries.length === 0) {
      if (out.skippedTags) {
        skippedTagFiles++;
        continue;
      }
      invalid++;
      results.push(invalidResult(out.file, out.error ?? 'Invalid test'));
      continue;
    }
    for (const entry of out.entries) {
      if (entry.result) {
        results.push(entry.result);
        if (entry.result.status !== 'passed') {
          if (quarantinedSet.has(path.resolve(cwd, entry.result.file))) quarantinedFailed++;
          else failed++;
        }
      } else {
        invalid++;
        results.push(invalidResult(out.file, entry.error ?? 'Invalid test'));
      }
    }
  }
  if (results.length === 0 && skippedTagFiles > 0) {
    const message = `No tests matched tags: ${(flags.tags ?? []).join(', ')}. ${skippedTagFiles} test file(s) skipped.`;
    if (!quiet) console.log(`\n${message}`);
    writeJunit([], flags);
    if (flags.json) console.log('[]');
    process.exitCode = 1;
    return;
  }
  if (quarantinedFailed > 0 && !quiet) {
    console.log(`\n${quarantinedFailed} quarantined test(s) failed — counted as QUAR and ignored for the exit code.`);
  }

  writeJunit(results, flags);

  const slackUrl = flags.slack ?? process.env.RUVI_SLACK_WEBHOOK;
  const wantSlack = !!slackUrl && (failed > 0 || invalid > 0 || quarantinedFailed > 0);
  if (flags.dryRun) {
    if (wantSlack || flags.prComment) {
      note('[dry run] Skipped Slack and GitHub updates; nothing was sent or changed.');
    }
  } else {
    if (wantSlack) {
      const res = await postSlack(slackUrl, slackRunText(results, { quarantinedFailures: quarantinedFailed, skippedQuarantined }));
      note(res.ok ? 'Slack: sent a failure summary.' : `[warn] Slack message failed: ${res.error}`);
    }
    if (flags.prComment) {
      try {
        const prNumber = flags.pr ? positiveInt(flags.pr, 0) || undefined : undefined;
        const posted = await postPrComment(buildPrComment(results, { quarantinedFailures: quarantinedFailed, skippedQuarantined }), { pr: prNumber });
        note(`GitHub: posted a pull request comment (PR #${posted.pr})${posted.url ? ` — ${posted.url}` : ''}`);
      } catch (err) {
        note(`[warn] GitHub pull request comment failed: ${errorText(err)}`);
        process.exitCode = 1;
      }
    }
  }

  if (flags.json) {
    const out = results.length === 1 ? results[0] : results;
    console.log(JSON.stringify(out, null, 2));
  }

    if (failed > 0 || invalid > 0) process.exitCode = 1;
  } finally {
    activeProfile.restore();
  }
}

async function local(args: string[]): Promise<void> {
  const model = takeOption(args, '--model') ?? process.env.RUVI_OLLAMA_MODEL ?? 'qwen3-vl:8b-instruct';
  const pull = takeFlag(args, '--pull');
  const write = takeFlag(args, '--write');
  const base = ollamaBase();
  const ollamaInstalled = hasCommand('ollama', ['--version']);

  if (pull) {
    if (!ollamaInstalled) {
      throw new Error('The "ollama" command was not found. Install Ollama from https://ollama.com/download, then run this again.');
    }
    console.log(`Pulling ${model} with Ollama (this can take a few minutes)...`);
    const res = spawnSync('ollama', ['pull', model], { stdio: 'inherit' });
    if (res.status !== 0) {
      throw new Error(`"ollama pull ${model}" failed. Check the model name at https://ollama.com/library.`);
    }
  }

  const models = await fetchOllamaModels(base);
  console.log('Local model setup (Ollama)\n');
  console.log(
    `${ollamaInstalled ? '[ ok ]' : '[ -- ]'} Ollama command${ollamaInstalled ? '' : ' — install from https://ollama.com/download'}`,
  );
  if (models === undefined) {
    console.log(`[ -- ] Ollama server at ${base} — not running. Start it with: ollama serve`);
  } else {
    console.log(`[ ok ] Ollama server at ${base} — ${models.length} model(s)`);
    if (models.length > 0) console.log(`       ${models.join(', ')}`);
  }
  const installed = models?.includes(model) ?? false;
  console.log(
    `${installed ? '[ ok ]' : '[ -- ]'} Model ${model}${installed ? ' is installed' : ` — pull it with: ollama pull ${model}`}`,
  );
  const family = familyForModel(model);
  console.log(`       Midscene family: ${family ?? '(unknown — use qwen3-vl, qwen2.5-vl, or a UI-TARS model)'}`);

  if (write) {
    const values: Record<string, string> = {
      MIDSCENE_MODEL_BASE_URL: `${base}/v1`,
      MIDSCENE_MODEL_API_KEY: 'ollama',
      MIDSCENE_MODEL_NAME: model,
    };
    if (family) values.MIDSCENE_MODEL_FAMILY = family;
    const file = path.resolve(process.cwd(), '.env');
    const changed = upsertEnvFile(file, values);
    Object.assign(process.env, values);
    console.log(
      `\n[ ok ] Wrote ${path.relative(process.cwd(), file) || '.env'}${changed.length > 0 ? ` (changed: ${changed.join(', ')})` : ' (no changes)'}`,
    );
  } else {
    console.log('\nRun "ruvi local --write" to save these settings to .env.');
  }

  const status = await aiStatus();
  console.log(
    `\nActive model: ${status.configured ? `${status.model} at ${status.baseUrl} (${status.source})` : 'none yet'}`,
  );
  console.log('Next: ruvi doctor, then ruvi run examples/tests/web-ai.yaml');
}

async function exploreCmd(args: string[]): Promise<void> {
  const platformText = takeOption(args, '--platform') ?? 'web';
  if (!PLATFORMS.includes(platformText as Platform)) {
    throw new Error(`"platform" must be one of: ${PLATFORMS.join(', ')}.`);
  }
  const platform = platformText as Platform;
  const brief = takeOption(args, '--brief') ?? '';
  const maxCases = positiveInt(takeOption(args, '--max-cases'), 5);
  const maxSteps = positiveInt(takeOption(args, '--max-steps'), 8);
  const headed = takeFlag(args, '--headed');
  const dryRun = takeFlag(args, '--dry-run');
  const saveTests = takeFlag(args, '--save-tests');
  const openPr = takeFlag(args, '--open-pr');
  const json = takeFlag(args, '--json');
  const targetText = takeOption(args, '--target') ?? args.find((a) => !a.startsWith('-'));
  const target = exploreTarget(platform, targetText);
  if (dryRun && openPr) {
    throw new Error('--open-pr cannot be used with --dry-run: a dry run must not change GitHub.');
  }

  if (!json) {
    const what =
      platform === 'web'
        ? 'URL'
        : platform === 'electron'
          ? 'executable'
          : platform === 'android'
            ? 'app id or URL (optional)'
            : platform === 'ios'
              ? 'bundle id or URL (optional)'
              : 'app path (optional)';
    console.log(`Explore (${platform}): ${targetText ?? what}${dryRun ? ' [dry run: simulated, no model call]' : ''}`);
  }

  const result = await explore({
    platform,
    target,
    brief,
    maxCases,
    maxSteps,
    headed,
    dryRun,
    saveTests,
    openPr,
    cwd: process.cwd(),
    onEvent: json
      ? undefined
      : (ev) => {
          if (ev.type === 'step' || ev.type === 'bug') console.log(` ${ev.message}`);
          else if (ev.type === 'plan') console.log(`\n${ev.message}`);
          else console.log(`  ${ev.message}`);
        },
  });

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`\nExplore ${result.status.toUpperCase()} — ${result.cases.length} case(s), ${result.bugs.length} bug(s), ${result.durationMs} ms`);
    if (result.error) console.log(`  ${result.error}`);
    for (const bug of result.bugs) console.log(`  ${bug.id} [${bug.severity}] ${bug.title}`);
    for (const c of result.cases) {
      if (c.savedTest) console.log(`  saved test: ${c.savedTest}`);
    }
    if (result.pr) console.log(`  draft PR: ${result.pr.url} (branch ${result.pr.branch})`);
    if (result.prError) console.log(`  PR error: ${result.prError}`);
    console.log(`  report:   explores/${result.id}/report.html`);
    console.log(`  markdown: explores/${result.id}/report.md`);
    if (result.bugs.length > 0) console.log(`  export:   ruvi export ${result.id}   (Markdown/JSON, or --github / --linear issues)`);
  }
  if (result.status !== 'passed' || result.prError) process.exitCode = 1;
}

async function generateCmd(args: string[]): Promise<void> {
  const brief = takeOption(args, '--brief');
  const name = takeOption(args, '--name');
  const out = takeOption(args, '--out');
  const headed = takeFlag(args, '--headed');
  const json = takeFlag(args, '--json');
  const url = args.find((a) => !a.startsWith('-'));
  if (!url) {
    throw new Error('Usage: ruvi generate <url> --brief "what to test" [--out tests/name.yaml] [--name "..."] [--headed] [--json]');
  }
  const res = await generateTest({ url, brief, name, out, headed, cwd: process.cwd() });
  if (json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`Created ${res.file} (${res.steps.length} steps, model ${res.model})`);
    console.log(`Name: ${res.name}`);
    console.log(`Run it: ruvi run ${res.file}`);
  }
}

async function initCmd(args: string[]): Promise<void> {
  const dir = takeOption(args, '--dir') ?? '.';
  const cwd = path.resolve(process.cwd(), dir);
  const res = initProject(cwd);
  console.log(`RUVI init in ${cwd}\n`);
  for (const f of res.created) console.log(`  created  ${f}`);
  for (const f of res.skipped) console.log(`  skipped  ${f}`);
  console.log('\nNext: ruvi doctor, ruvi local --write (for local Ollama), ruvi run tests');
}

async function affectedCmd(args: string[]): Promise<void> {
  const base = takeOption(args, '--base') ?? process.env.RUVI_BASE_REF ?? 'HEAD';
  const dir = takeOption(args, '--dir');
  const json = takeFlag(args, '--json');
  const ai = takeFlag(args, '--ai');
  const dryRun = takeFlag(args, '--dry-run');
  const cwd = process.cwd();
  const testsDir = dir ? path.resolve(cwd, dir) : defaultTestsDir(cwd);
  const result = ai && !dryRun ? await affectedTestsWithAi(base, testsDir, cwd) : affectedTests(base, testsDir, cwd);
  const aiInfo: AiAffectedResult['ai'] | undefined = 'ai' in result ? (result as AiAffectedResult).ai : undefined;
  if (result.skipped.length > 0) process.exitCode = 1;
  if (json) {
    console.log(JSON.stringify(aiInfo ? { ...result, ai: aiInfo } : result, null, 2));
    return;
  }
  console.log(`Changed files since ${result.base}: ${result.changedFiles.length}`);
  if (aiInfo) console.log(`Selection: ${aiInfo.used ? `AI (${aiInfo.model})` : `file matching${aiInfo.note ? ` — ${aiInfo.note}` : ''}`}`);
  for (const f of result.changedFiles) console.log(`  changed  ${f}`);
  console.log(`\nAffected tests: ${result.tests.length}`);
  for (const t of result.tests) {
    console.log(`  ${t.platform.padEnd(8)} ${t.name} (${t.file})`);
    console.log(`           ${t.reasons.join('; ')}`);
  }
  for (const s of result.skipped) console.log(`  skipped  ${s.file}: ${s.error}`);
  if (result.tests.length > 0) console.log('\nRun them: ruvi run --changed');
}

async function exportCmd(args: string[]): Promise<void> {
  const cwd = process.cwd();
  const json = takeFlag(args, '--json');
  const github = takeFlag(args, '--github');
  const linear = takeFlag(args, '--linear');
  const dryRun = takeFlag(args, '--dry-run');
  const uploadEvidence = !takeFlag(args, '--no-upload-evidence');
  const outOpt = takeOption(args, '--out');
  const formatOpt = (takeOption(args, '--format') ?? 'md,json').toLowerCase();
  const extraLabels = (takeOption(args, '--label') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const formats = formatOpt.split(',').map((s) => s.trim());
  const wantMd = formats.some((f) => f === 'md' || f === 'markdown' || f === 'all');
  const wantJson = formats.some((f) => f === 'json' || f === 'all');
  if (!wantMd && !wantJson) throw new Error('--format must be md, json, or md,json.');

  const arg = args.find((a) => !a.startsWith('-'));
  let exploreDir: string;
  if (arg && arg !== 'latest') {
    const direct = path.resolve(cwd, arg);
    const under = path.join(cwd, 'explores', arg);
    if (fs.existsSync(path.join(direct, 'result.json'))) exploreDir = direct;
    else if (fs.existsSync(path.join(under, 'result.json'))) exploreDir = under;
    else throw new Error(`Explore not found: ${arg}. Look in ./explores, or run "ruvi explore" first.`);
  } else {
    const latest = findExploreResults(cwd)[0];
    if (!latest) throw new Error('No explore results found in ./explores. Run "ruvi explore ..." first.');
    exploreDir = path.join(cwd, 'explores', latest.id);
  }
  const result = JSON.parse(fs.readFileSync(path.join(exploreDir, 'result.json'), 'utf8')) as ExploreResult;
  const items = buildBugExports(result, extraLabels, exploreDir);
  const say = (line: string) => {
    if (!json) console.log(line);
  };
  const warn = (line: string) => {
    if (json) console.error(line);
    else console.log(line);
  };
  if (items.length === 0) {
    if (json) console.log(JSON.stringify({ exploreId: result.id, bugs: 0, files: [], github: [], linear: [] }, null, 2));
    else console.log(`Explore ${result.id} has no bugs to export.`);
    return;
  }

  const outDir = outOpt ? path.resolve(cwd, outOpt) : path.join(exploreDir, 'exports');
  const written = writeBugExports(result, items, outDir, { md: wantMd, json: wantJson });
  const rel = (f: string) => path.relative(cwd, f).split(path.sep).join('/') || f;
  say(`Exported ${items.length} bug(s) from explore ${result.id}`);
  for (const f of written.files) say(`  wrote ${rel(f)}`);

  type Outcome = { id: string; ok: boolean; url?: string; number?: number; identifier?: string; error?: string };
  const summary: { exploreId: string; bugs: number; files: string[]; github: Outcome[]; linear: Outcome[] } = {
    exploreId: result.id,
    bugs: items.length,
    files: written.files.map(rel),
    github: [],
    linear: [],
  };

  const printOutcome = (label: string, o: { id: string; title: string; ok: boolean; url?: string; identifier?: string; number?: number; error?: string; uploaded?: number; warnings?: string[] }) => {
    for (const w of o.warnings ?? []) warn(`[warn] ${label} ${o.id}: ${w}`);
    if (o.ok) {
      const where = label === 'GitHub' ? `GitHub issue #${o.number}: ${o.url}` : `Linear issue ${o.identifier}: ${o.url}`;
      const extra = o.uploaded ? `, ${o.uploaded} evidence image(s) uploaded` : '';
      say(`  ${where} — ${o.title}${extra}`);
    } else {
      warn(`[warn] ${label} issue failed for ${o.id}: ${o.error}`);
      process.exitCode = 1;
    }
  };

  if (github) {
    if (dryRun) {
      for (const item of items) {
        const payload = githubIssuePayload(item);
        const ev = uploadEvidence && item.evidence.length > 0 ? ` — evidence: ${item.evidence.length} image(s) will be uploaded` : '';
        say(`[dry run] GitHub issue: "${payload.title}" — labels: ${payload.labels.join(', ')}${ev}`);
      }
      summary.github = items.map((i) => ({ id: i.id, ok: true }));
    } else {
      try {
        const outcomes = await createGithubIssues(items, { dryRun: false, uploadEvidence });
        summary.github = outcomes;
        for (const o of outcomes) printOutcome('GitHub', o);
      } catch (err) {
        warn(`[warn] GitHub issues not created: ${errorText(err)}`);
        process.exitCode = 1;
      }
    }
  }

  if (linear) {
    if (dryRun) {
      const teamId = process.env.RUVI_LINEAR_TEAM_ID || process.env.LINEAR_TEAM_ID || 'TEAM_ID';
      for (const item of items) {
        const vars = linearIssueVariables({ teamId }, item);
        const ev = uploadEvidence && item.evidence.length > 0 ? ` — evidence: ${item.evidence.length} image(s) will be uploaded` : '';
        say(`[dry run] Linear issue: "${vars.input.title}" — priority ${vars.input.priority}, team ${teamId}, labels: ${item.labels.join(', ')}${ev}`);
      }
      summary.linear = items.map((i) => ({ id: i.id, ok: true }));
    } else {
      try {
        const cfg = linearConfig();
        const outcomes = await createLinearIssues(items, { dryRun: false, uploadEvidence, cfg });
        summary.linear = outcomes;
        for (const o of outcomes) printOutcome('Linear', o);
      } catch (err) {
        warn(`[warn] Linear issues not created: ${errorText(err)}`);
        process.exitCode = 1;
      }
    }
  }

  if (!github && !linear) {
    say('');
    say(`Create issues from these files, or run: ruvi export ${result.id} --github   (or --linear)`);
  }
  if (json) console.log(JSON.stringify(summary, null, 2));
}

async function recordCmd(args: string[]): Promise<void> {
  const out = takeOption(args, '--out');
  const name = takeOption(args, '--name');
  const durationText = takeOption(args, '--duration');
  const cdp = takeOption(args, '--cdp');
  const headless = takeFlag(args, '--headless');
  const json = takeFlag(args, '--json');
  const url = args.find((a) => !a.startsWith('-'));
  if (!url) {
    throw new Error(
      'Usage: ruvi record <url> [--out tests/flow.yaml] [--name "..."] [--headless] [--duration N] [--cdp http://127.0.0.1:9222]',
    );
  }
  const cwd = process.cwd();
  if (!json) {
    const target = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : path.resolve(cwd, url);
    console.log(`Recording a flow on ${target}`);
    if (headless && !durationText) {
      console.log('Headless mode: recording stops after 15 seconds (set --duration to change).');
    } else {
      console.log('Interact with the page. Stop with Ctrl+C, by closing the browser window, or after --duration seconds.');
    }
  }
  const result = await recordFlow({
    url,
    out,
    name,
    headless,
    cdp,
    durationSec: durationText ? positiveInt(durationText, 0) : undefined,
    cwd,
    onAction: json
      ? undefined
      : (a, count) => {
          const value = a.value !== undefined ? ` = ${JSON.stringify(a.value)}` : '';
          console.log(`  recorded #${count}: ${a.type} ${a.selector}${value}`);
        },
  });
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`\nSaved ${result.file} (${result.steps.length} step${result.steps.length === 1 ? '' : 's'})`);
    if (result.steps.length === 0) console.log('No actions were recorded. Run it again and click or type in the page.');
    console.log(`Run it: ruvi run ${result.file}`);
  }
}

async function inboxCmd(args: string[]): Promise<void> {
  const smtpPort = positiveInt(takeOption(args, '--smtp-port'), 1025);
  const httpPort = positiveInt(takeOption(args, '--http-port'), 8025);
  const host = takeOption(args, '--host') ?? '127.0.0.1';
  const server = await startInbox({
    smtpPort,
    httpPort,
    host,
    onEmail: (m) => {
      console.log(`\n[email] from ${m.from || '(unknown)'} to ${m.to.join(', ') || '(unknown)'} — "${m.subject}"`);
      console.log(`        ${m.text.replace(/\s+/g, ' ').slice(0, 300)}`);
    },
    onSms: (m) => {
      console.log(`\n[sms] from ${m.from || '(unknown)'} to ${m.to || '(unknown)'} — ${m.text.slice(0, 300)}`);
    },
  });
  console.log('RUVI inbox\n');
  console.log(`  SMTP: ${host}:${server.smtpPort}  (give this to your app: host ${host}, port ${server.smtpPort}, no login, no TLS)`);
  console.log(`  HTTP: ${server.url}  (email/sms steps use RUVI_INBOX_URL; default ${server.url})`);
  console.log('  SMS:  POST JSON to ' + server.url + '/api/sms  {"from":"+1555...","to":"+1555...","text":"Code 123456"}');
  console.log('\nWaiting for messages... Press Ctrl+C to stop.');
  const stop = async () => {
    await server.close().catch(() => {});
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  await new Promise(() => {});
}

function knowledgeCmd(args: string[]): void {
  const cwd = process.cwd();
  const sub = args[0] === 'add' || args[0] === 'list' || args[0] === 'clear' ? args.shift()! : 'list';
  const rel = path.relative(cwd, knowledgeFile(cwd)) || 'knowledge.md';
  if (sub === 'add') {
    const note = args.join(' ').trim();
    if (!note) throw new Error('Usage: ruvi knowledge add "a note for the AI agents"');
    const file = addKnowledge(note, cwd);
    console.log(`Added a note to ${path.relative(cwd, file) || file}`);
  } else if (sub === 'clear') {
    clearKnowledge(cwd);
    console.log(`Cleared ${rel}`);
  } else {
    const notes = listKnowledge(cwd);
    console.log(`Knowledge (${rel}): ${notes.length} note(s)`);
    for (const n of notes) console.log(`  - ${n}`);
    if (notes.length === 0) {
      console.log('  (empty) Add a note with: ruvi knowledge add "..." — explore, generate, and heal use these notes.');
    }
  }
}

function quarantineCmd(args: string[]): void {
  const cwd = process.cwd();
  const sub = args[0] === 'add' || args[0] === 'remove' || args[0] === 'list' || args[0] === 'scan' ? args.shift()! : 'list';
  if (sub === 'add') {
    const reason = takeOption(args, '--reason');
    const file = args.find((a) => !a.startsWith('-'));
    if (!file) throw new Error('Usage: ruvi quarantine add <test.yaml> [--reason "why"]');
    const entry = addQuarantine(cwd, file, reason);
    console.log(`Quarantined ${entry.file}${entry.reason ? ` — ${entry.reason}` : ''}. "ruvi run" skips it until you remove it.`);
    return;
  }
  if (sub === 'remove') {
    const file = args.find((a) => !a.startsWith('-'));
    if (!file) throw new Error('Usage: ruvi quarantine remove <test.yaml>');
    const ok = removeQuarantine(cwd, file);
    console.log(ok ? `Removed ${file} from quarantine.` : `${file} is not in the quarantine list.`);
    if (!ok) process.exitCode = 1;
    return;
  }
  if (sub === 'scan') {
    const added = scanFlaky(cwd);
    if (added.length === 0) console.log('No new flaky tests found in the run history.');
    else for (const e of added) console.log(`  quarantined ${e.file} — ${e.reason}`);
    return;
  }
  const entries = loadQuarantine(cwd);
  console.log(`Quarantined tests (${entries.length}):`);
  for (const e of entries) {
    console.log(`  ${e.file}${e.reason ? ` — ${e.reason}` : ''}${e.addedAt ? ` (added ${e.addedAt.slice(0, 10)})` : ''}`);
  }
  if (entries.length === 0) {
    console.log('  (none) Add one with: ruvi quarantine add tests/flaky.yaml --reason "flaky"');
  }
}

function statsCmd(args: string[]): void {
  const cwd = process.cwd();
  const json = takeFlag(args, '--json');
  const stats = testStats(cwd);
  if (json) {
    console.log(JSON.stringify(stats, null, 2));
    return;
  }
  if (stats.length === 0) {
    console.log('No run history yet. Run a test with "ruvi run".');
    return;
  }
  const quarantined = new Set(loadQuarantine(cwd).map((e) => e.file));
  console.log('Test health (last 20 runs per test)\n');
  for (const s of stats) {
    const flags = [s.flaky ? 'flaky' : '', quarantined.has(s.file) ? 'quarantined' : ''].filter(Boolean);
    const last = s.lastStatus ? `  last: ${s.lastStatus} ${String(s.lastAt ?? '').slice(0, 16).replace('T', ' ')}` : '';
    console.log(`  ${s.file.padEnd(42)} ${s.passed}/${s.runs} passed${flags.length > 0 ? `  [${flags.join(', ')}]` : ''}${last}`);
  }
  const flaky = stats.filter((s) => s.flaky && !quarantined.has(s.file));
  if (flaky.length > 0) console.log(`\n${flaky.length} flaky test(s) are not quarantined yet. Run: ruvi quarantine scan`);
}

function cacheCmd(args: string[]): void {
  const cwd = process.cwd();
  const sub = args[0] ?? 'clear';
  if (sub !== 'clear') throw new Error('Usage: ruvi cache clear [test.yaml]');
  const file = args[1];
  const removed = clearCache(cwd, file ? path.resolve(cwd, file) : undefined);
  console.log(removed > 0 ? `Removed ${removed} replay cache file(s).` : 'No replay cache to clear.');
}

function dataCmd(args: string[]): void {
  const cwd = process.cwd();
  const count = (name: string): number => {
    const raw = takeOption(args, name);
    if (raw === undefined) return 1;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0 || value > 1000) {
      throw new Error(`${name} needs a whole number from 0 to 1000.`);
    }
    return value;
  };
  const users = count('--users');
  const products = count('--products');
  const orders = count('--orders');
  if (users + products + orders === 0) throw new Error('Ask for at least one user, product, or order.');
  const seedRaw = takeOption(args, '--seed');
  let seed: number | undefined;
  if (seedRaw !== undefined) {
    const value = Number(seedRaw);
    if (!Number.isInteger(value) || value < 0) throw new Error('--seed needs a whole number (0 or more).');
    seed = value;
  }
  const currency = (takeOption(args, '--currency') ?? 'USD').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('--currency needs a 3-letter code such as USD or EUR.');
  const json = takeFlag(args, '--json');
  const out = path.resolve(cwd, takeOption(args, '--out') ?? dataFile(cwd));
  if (args.length) throw new Error("Unexpected argument for ruvi data: " + args[0]);
  const data = generateFakeData({ users, products, orders, seed, currency });
  const saved = writeData(out, data);
  if (json) {
    console.log(JSON.stringify(saved, null, 2));
    return;
  }
  const rel = path.relative(cwd, out) || out;
  console.log(`Wrote fake data to ${rel}: ${data.users.length} user(s), ${data.products.length} product(s), ${data.orders.length} order(s) (seed ${data.seed}).`);
  if (out !== dataFile(cwd)) {
    console.log('Custom export only. Tests load variables from .ruvi/data.json. Copy this file there to use these values.');
    return;
  }
  if (data.users[0]) {
    const u = data.users[0];
    console.log(`  user1:    {{user1.name}} = ${u.name}, {{user1.email}} = ${u.email}, {{user1.password}} = ${u.password}`);
  }
  if (data.products[0]) {
    console.log(`  product1: {{product1.name}} = ${data.products[0].name}, {{product1.sku}} = ${data.products[0].sku}, {{product1.price}} = ${data.products[0].price}`);
  }
  if (data.orders[0]) {
    console.log(`  order1:   {{order1.id}} = ${data.orders[0].id}, {{order1.total}} = ${data.orders[0].total}, {{order1.status}} = ${data.orders[0].status}`);
  }
  console.log('Tests load these variables automatically. Values in the test file itself win over these.');
}

function memoryCmd(args: string[]): void {
  const cwd = process.cwd();
  const sub = args[0] === 'add' || args[0] === 'list' || args[0] === 'forget' || args[0] === 'clear' ? args.shift()! : 'list';
  if (sub === 'add') {
    const text = args.join(' ').trim();
    if (!text) throw new Error('Usage: ruvi memory add "something the AI agents should remember"');
    const entry = addMemory('note', text, cwd);
    console.log(entry ? `Saved to memory (${path.relative(cwd, memoryFile(cwd)) || 'memory.json'}).` : 'The same note is already in recent memory.');
    return;
  }
  if (sub === 'forget') {
    const match = args.join(' ').trim();
    if (!match) throw new Error('Usage: ruvi memory forget <id|text>   (get an id from: ruvi memory list)');
    const removed = forgetMemory(cwd, match);
    console.log(removed.length > 0 ? `Forgot ${removed.length} entr${removed.length === 1 ? 'y' : 'ies'}.` : `No memory entry matches "${match}".`);
    return;
  }
  if (sub === 'clear') {
    clearMemory(cwd);
    console.log('Cleared the run memory.');
    return;
  }
  const entries = loadMemory(cwd);
  console.log(`Memory (${entries.length} entr${entries.length === 1 ? 'y' : 'ies'})`);
  for (const e of entries) console.log(`  [${e.kind.padEnd(7)}] ${e.at.slice(0, 16).replace('T', ' ')}  ${e.id.slice(0, 8)}  ${e.text}`);
  if (entries.length === 0) {
    console.log('  (empty) Entries are added after failed runs, fixed tests, healed selectors, flaky flips, and explore sessions. Add one with: ruvi memory add "..."');
  }
}

function maestroCmd(args: string[]): void {
  const file = args.find((a) => !a.startsWith('-'));
  if (!file) throw new Error('Usage: ruvi maestro <test.yaml>   (prints the Maestro flow for a test)');
  const spec = loadSpec(file);
  process.stdout.write(toMaestroFlow(spec));
}

function workflowCliOptions(args: string[]): {
  headed: boolean;
  trace: boolean;
  browser?: BrowserName;
  viewport?: ViewportConfig;
  profile?: string;
  diagnose: boolean;
  dryRun: boolean;
} {
  const headed = takeFlag(args, '--headed');
  const trace = takeFlag(args, '--trace');
  const diagnose = takeFlag(args, '--diagnose');
  const dryRun = takeFlag(args, '--dry-run');
  const browserRaw = takeOption(args, '--browser');
  let browser: BrowserName | undefined;
  if (browserRaw !== undefined) {
    const list = parseBrowserList(browserRaw);
    if (list.length !== 1) throw new Error('Use one browser for this command: chromium, firefox, or webkit.');
    browser = list[0];
  }
  const viewportRaw = takeOption(args, '--viewport');
  const viewport = viewportRaw !== undefined ? parseViewport(viewportRaw) : undefined;
  const profile = takeOption(args, '--profile');
  return {
    headed,
    trace,
    diagnose,
    dryRun,
    ...(browser ? { browser } : {}),
    ...(viewport ? { viewport } : {}),
    ...(profile ? { profile } : {}),
  };
}

function printRunBrief(run: RunResult, cwd: string): void {
  const traceNote = run.trace ? ` — trace: runs/${run.id}/${run.trace}` : '';
  console.log(`Run: ${run.status.toUpperCase()} ${run.name} — runs/${run.id}/report.html${traceNote}`);
  if (run.status === 'failed' && run.diagnosis) console.log(formatDiagnosis(run.diagnosis));
  if (run.aiUsage && run.aiUsage.calls > 0) {
    console.log(
      `AI usage: ${run.aiUsage.calls} call(s), ${run.aiUsage.durationMs} ms, est. $${run.aiUsage.estimatedCostUsd.toFixed(6)}`,
    );
  }
}

async function demoCmd(args: string[]): Promise<void> {
  const noOpen = takeFlag(args, '--no-open');
  const json = takeFlag(args, '--json');
  const headed = takeFlag(args, '--headed');
  const res = await runDemo({
    cwd: process.cwd(),
    headed,
    noOpen,
    open: noOpen || json ? false : !process.env.CI,
  });
  if (json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(res.message);
  }
  if (!res.bugDetected) process.exitCode = 1;
}

async function diagnoseCmd(args: string[]): Promise<void> {
  const json = takeFlag(args, '--json');
  const noAi = takeFlag(args, '--no-ai');
  const selector = args.find((a) => !a.startsWith('-')) ?? 'latest-failed';
  const cwd = process.cwd();
  const res = await diagnoseSavedRun(cwd, selector, { useAi: !noAi });
  if (json) {
    console.log(
      JSON.stringify(
        {
          runId: res.run.id,
          status: res.run.status,
          diagnosis: res.diagnosis,
          updated: res.updated,
          report: res.updated ? `runs/${res.run.id}/report.html` : undefined,
        },
        null,
        2,
      ),
    );
    return;
  }
  console.log(formatDiagnosis(res.diagnosis));
  if (res.diagnosis.evidence.length === 0 && res.run.status !== 'failed') {
    // Passed runs have nothing to diagnose.
  }
  console.log(`\nRun: ${res.run.id} (${res.run.status})`);
  if (res.updated) console.log(`Report updated: runs/${res.run.id}/report.html`);
  if (!res.diagnosis.ai && !noAi) {
    console.log('Note: no AI model is configured; showing the local rule-based diagnosis. Run "ruvi local --write" or set a model API key for AI diagnosis.');
  }
}

async function traceCmd(args: string[]): Promise<void> {
  const printPath = takeFlag(args, '--path');
  const json = takeFlag(args, '--json');
  const arg = args.find((a) => !a.startsWith('-')) ?? 'latest-failed';
  const cwd = process.cwd();
  let traceFile: string;
  let runId: string | undefined;
  const direct = path.resolve(cwd, arg);
  if (fs.existsSync(direct) && fs.statSync(direct).isFile()) {
    traceFile = direct;
  } else {
    const run = loadRunResult(cwd, arg);
    if (!run.trace) {
      throw new Error(`No Playwright trace for run ${run.id}. Record one with "ruvi run --trace ..." or "ruvi demo".`);
    }
    runId = run.id;
    traceFile = path.join(cwd, 'runs', run.id, run.trace);
  }
  if (!fs.existsSync(traceFile)) throw new Error(`Trace file not found: ${traceFile}`);
  if (printPath || json) {
    if (json) {
      console.log(JSON.stringify({ runId, path: traceFile, relative: path.relative(cwd, traceFile).split(path.sep).join('/') }, null, 2));
    } else {
      console.log(path.relative(cwd, traceFile).split(path.sep).join('/'));
    }
    return;
  }
  console.log(`Opening Playwright trace: ${path.relative(cwd, traceFile).split(path.sep).join('/')}`);
  const require = createRequire(import.meta.url);
  let cliPath = '';
  try {
    const resolved = require.resolve('playwright');
    const candidate = path.join(path.dirname(resolved), 'cli.js');
    if (fs.existsSync(candidate)) cliPath = candidate;
  } catch {
    cliPath = '';
  }
  if (!cliPath) {
    console.log(`Run the viewer with: npx playwright show-trace ${traceFile}`);
    return;
  }
  const child = spawnSync(process.execPath, [cliPath, 'show-trace', traceFile], { stdio: 'inherit' });
  if (child.error) throw new Error(`Cannot open the trace viewer: ${child.error.message}`);
  if (typeof child.status === 'number' && child.status !== 0) process.exitCode = child.status;
}

async function regressionCmd(args: string[]): Promise<void> {
  const sub = args[0] && !args[0].startsWith('-') ? args.shift()! : 'create';
  if (sub !== 'create') throw new Error('Usage: ruvi regression create BUG-12 [--explore id] [--no-run] [--force] [--json]');
  const json = takeFlag(args, '--json');
  const noRun = takeFlag(args, '--no-run');
  const force = takeFlag(args, '--force');
  const exploreId = takeOption(args, '--explore');
  const opts = workflowCliOptions(args);
  const bugId = args.find((a) => !a.startsWith('-'));
  if (!bugId) {
    throw new Error('Usage: ruvi regression create BUG-12 [--explore id] [--no-run] [--force] [--headed] [--trace] [--browser B] [--viewport V] [--profile P] [--json]');
  }
  const cwd = process.cwd();
  const res = await createRegression(cwd, bugId, {
    ...opts,
    ...(exploreId ? { exploreId } : {}),
    run: !noRun,
    force,
  });
  if (json) {
    console.log(JSON.stringify(res, null, 2));
  } else if (opts.dryRun) {
    console.log(`DRY RUN — no regression test or record was written. Would use: ${res.file}`);
    console.log(`Bug: ${res.record.bugId} — ${res.record.title}`);
    if (res.run) printRunBrief(res.run, cwd);
  } else {
    console.log(`${res.created ? 'Created' : 'Existing'} regression test: ${res.file}`);
    console.log(`Bug: ${res.record.bugId} — ${res.record.title}`);
    if (res.created && res.run) {
      console.log(
        res.reproduced === true
          ? 'VERIFIED — the regression test reproduces the bug (it fails as expected).'
          : res.reproduced === false
            ? res.reproductionReason
              ? `NOT REPRODUCED — ${res.reproductionReason}.`
              : 'NOT REPRODUCED — the regression test passed, so the bug may already be fixed.'
            : 'Saved without running the test.',
      );
      printRunBrief(res.run, cwd);
    } else if (!res.created && res.reproduced === false) {
      console.log(`NOT REPRODUCED — ${res.reproductionReason ?? 'the previous test passed'}. Use --force to retry.`);
    } else if (!res.created && res.record.verified) {
      console.log('This regression test is marked verified (the fix passed it). Use --force to rebuild it from the explore case.');
    } else if (!res.created) {
      console.log('Use --force to rebuild the regression test from the explore case.');
    }
    if (res.created) console.log(`Next: ruvi run ${res.file}`);
  }
  if (!noRun && res.reproduced === false) process.exitCode = 1;
}

async function reproduceCmd(args: string[]): Promise<void> {
  const json = takeFlag(args, '--json');
  const exploreId = takeOption(args, '--explore');
  const opts = workflowCliOptions(args);
  const bugId = args.find((a) => !a.startsWith('-'));
  if (!bugId) {
    throw new Error('Usage: ruvi reproduce BUG-12 [--explore id] [--headed] [--trace] [--browser B] [--viewport V] [--profile P] [--json]');
  }
  const cwd = process.cwd();
  const res = await reproduceBug(cwd, bugId, { ...opts, ...(exploreId ? { exploreId } : {}) });
  if (json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`${res.reproduced ? 'REPRODUCED' : 'NOT REPRODUCED'} ${res.bugId}: ${res.bugTitle}`);
    if (res.reproductionReason) console.log(`Reason: ${res.reproductionReason}.`);
    console.log(`Explore: ${res.exploreId}`);
    console.log(`Test: ${res.file}`);
    printRunBrief(res.run, cwd);
    if (res.reproduced) console.log(`Next: ruvi regression create ${res.bugId} --explore ${res.exploreId}`);
  }
  if (!res.reproduced) process.exitCode = 1;
}

async function verifyCmd(args: string[]): Promise<void> {
  const json = takeFlag(args, '--json');
  const lastFailure = takeFlag(args, '--last-failure');
  const before = takeOption(args, '--before');
  const after = takeOption(args, '--after');
  const dir = takeOption(args, '--dir');
  const opts = workflowCliOptions(args);
  const cwd = process.cwd();
  let res;
  if (before !== undefined || after !== undefined) {
    if (before === undefined || after === undefined) {
      throw new Error('Use --before <ref> --after <ref> together: ruvi verify --before main --after HEAD');
    }
    if (lastFailure) throw new Error('Use --last-failure or --before/--after, not both.');
    const inputs = dir ? [dir] : args.length > 0 ? args : undefined;
    res = await verifyBetween(cwd, before, after, { ...opts, ...(inputs ? { inputs } : {}) });
  } else {
    if (dir) throw new Error('--dir works with --before/--after.');
    res = await verifyLastFailure(cwd, opts);
  }
  if (json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(res.summary);
    for (const run of res.runs ?? (res.run ? [res.run] : [])) {
      console.log('');
      printRunBrief(run, cwd);
    }
    if (res.regression) console.log(`Regression test: ${res.regression}`);
  }
  if (!res.passed) process.exitCode = 1;
}

function clusterCmd(args: string[]): void {
  const json = takeFlag(args, '--json');
  const runArgs = args.filter((a) => !a.startsWith('-'));
  const clusters = clusterRuns(process.cwd(), runArgs.length > 0 ? runArgs : undefined);
  if (json) {
    console.log(JSON.stringify(clusters, null, 2));
    return;
  }
  console.log(formatClusters(clusters));
}

function exportPlaywrightCmd(args: string[]): void {
  const json = takeFlag(args, '--json');
  const out = takeOption(args, '--out') ?? 'playwright-tests';
  const cwd = process.cwd();
  const inputs = args.length > 0 ? args : [defaultTestsDir(cwd)];
  const results = exportToPlaywright(inputs, out, cwd);
  if (json) {
    console.log(JSON.stringify(results, null, 2));
    return;
  }
  console.log(`Exported ${results.length} Playwright test file(s) to ${out}/`);
  for (const r of results) console.log(`  ${r.source} → ${r.output}`);
  console.log('\nRun them: npx playwright test');
}

async function watchCmd(args: string[]): Promise<void> {
  const headed = takeFlag(args, '--headed');
  const trace = takeFlag(args, '--trace');
  const video = takeFlag(args, '--video');
  const diagnose = takeFlag(args, '--diagnose');
  const dryRun = takeFlag(args, '--dry-run');
  const browser = takeOption(args, '--browser');
  const viewport = takeOption(args, '--viewport');
  const viewports = takeOption(args, '--viewports');
  const tags = takeOption(args, '--tags') ?? takeOption(args, '--tag');
  const profile = takeOption(args, '--profile');
  const parallel = takeOption(args, '--parallel');
  const cwd = process.cwd();
  const inputs = args.length > 0 ? args : [defaultTestsDir(cwd)];
  const runFlags: string[] = [];
  if (browser) runFlags.push('--browser', browser);
  if (viewport) runFlags.push('--viewport', viewport);
  if (viewports) runFlags.push('--viewports', viewports);
  if (tags) runFlags.push('--tags', tags);
  if (profile) runFlags.push('--profile', profile);
  if (parallel) runFlags.push('--parallel', parallel);
  if (headed) runFlags.push('--headed');
  if (trace) runFlags.push('--trace');
  if (video) runFlags.push('--video');
  if (diagnose) runFlags.push('--diagnose');
  if (dryRun) runFlags.push('--dry-run');
  const cliPath = process.argv[1];
  const active = activateProfile(cwd, profile);
  const runFiles = (targets: string[]) => {
    const child = spawnSync(process.execPath, [cliPath, 'run', ...targets, ...runFlags], { cwd, stdio: 'inherit' });
    if (child.error) console.error(`Cannot start the test run: ${child.error.message}`);
  };
  // Write synchronously so watch lines stay before output from the inherited child.
  // A full non-blocking stdout pipe can throw EAGAIN; retry until the reader drains it.
  const waitBuffer = new Int32Array(new SharedArrayBuffer(4));
  const say = (msg: string) => {
    const buf = Buffer.from(msg + '\n');
    let offset = 0;
    while (offset < buf.length) {
      try {
        const n = fs.writeSync(1, buf, offset, buf.length - offset);
        if (n <= 0) break;
        offset += n;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EAGAIN') {
          Atomics.wait(waitBuffer, 0, 0, 5);
          continue;
        }
        console.log(msg);
        break;
      }
    }
  };
  let snapshot = listWatchFiles(cwd);
  say(`Watching for changes in ${inputs.join(', ')}... (Ctrl+C to stop)`);
  runFiles(inputs);
  const timer = setInterval(() => {
    const next = listWatchFiles(cwd);
    const changed = diffSnapshots(snapshot, next);
    if (changed.length === 0) return;
    snapshot = next;
    const shown = changed.slice(0, 5).join(', ') + (changed.length > 5 ? ` (+${changed.length - 5} more)` : '');
    say(`\nChanged: ${shown}`);
    const selection = selectAffectedTests(changed, inputs, cwd);
    const targets = changed.includes('.ruvi/config.yaml')
      ? testCandidates(inputs, cwd).map((file) => path.resolve(cwd, file))
      : selection.tests.map((t) => path.resolve(cwd, t.file));
    if (targets.length === 0) {
      say('No affected tests. Waiting for changes...');
      return;
    }
    say(`Rerunning ${targets.length} affected test(s)...`);
    // Keep the pre-run snapshot: edits made while tests ran will trigger another pass.
    runFiles(targets);
  }, 800);
  await new Promise<void>((resolve) => {
    const stop = () => {
      clearInterval(timer);
      active.restore();
      resolve();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
}

async function serve(args: string[]): Promise<void> {
  const portText = takeOption(args, '--port') ?? process.env.RUVI_PORT ?? '3000';
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port: ${portText}`);
  }
  const host = takeOption(args, '--host') ?? process.env.RUVI_HOST ?? '127.0.0.1';
  const dir = takeOption(args, '--dir');
  const testsDir = dir ? path.resolve(dir) : defaultTestsDir();
  const server = await startServer({ port, testsDir, host });
  const shown = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const base = `http://${shown}:${port}`;
  if (fs.existsSync(path.join(process.cwd(), 'site', 'index.html'))) {
    console.log(`RUVI website:     ${base}/`);
  }
  console.log(`RUVI dashboard:   ${base}/app?token=${server.token}`);
  console.log(`Access token:     ${server.token}`);
  console.log(`Tests folder:     ${testsDir}`);
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    console.log(`Warning: listening on ${host}. Keep the token private; the dashboard can run tests on this machine.`);
  }
  console.log('Press Ctrl+C to stop.');
}

function help(): void {
  console.log(`RUVI ${VERSION} — AI QA for web, mobile, and desktop apps

Usage:
  ruvi doctor                         Check the local setup for each platform
  ruvi demo [--no-open] [--json]      Try RUVI now: bundled shop, a passing run and a real bug
  ruvi local [--model M] [--pull] [--write]   Set up a local Ollama vision model
  ruvi list [dir]                     List YAML and plain-English tests
  ruvi run [file|dir ...] [options]   Run tests and write reports
  ruvi watch [file|dir ...] [run options]   Rerun affected tests when project files change
  ruvi verify [--last-failure | --before ref --after ref]   Verify a fix or a diff
  ruvi diagnose [run-id | latest-failed] [--json] [--no-ai]   Explain why a run failed
  ruvi trace [run-id | latest-failed] [--path] [--json]   Open a Playwright trace in the trace viewer
  ruvi reproduce BUG-12 [--explore id]   Run an explore bug case again to confirm it reproduces
  ruvi regression create BUG-12 [--explore id] [--no-run] [--force]   Save and verify a regression test
  ruvi cluster [run ids ...] [--json]  Group failed tests by shared root cause
  ruvi export-playwright [file|dir ...] [--out dir] [--json]   Export tests as standalone Playwright TypeScript
  ruvi generate <url> --brief "..."   Write a YAML test from a page and a brief
  ruvi explore <target> --brief "..." AI bug bash: plan cases, run them, report bugs
  ruvi record <url> [options]         Record clicks and typing into a YAML test
  ruvi affected [--base ref] [--ai]   List affected tests, optionally adding AI suggestions
  ruvi export [explore-id | latest]   Export explore bugs as Markdown/JSON, or create GitHub/Linear issues
  ruvi memory [list | add "note" | forget <id|text> | clear]   What RUVI learned from past runs
  ruvi cache [clear]                  Remove saved query replay entries (.ruvi/cache)
  ruvi data [--users N] [--products N] [--orders N] [--seed S] [--out file]   Only .ruvi/data.json loads automatically
  ruvi inbox [--smtp-port 1025] [--http-port 8025]   Local test inbox for email and SMS steps
  ruvi knowledge [add "note" | list | clear]         Notes the AI agents use as context
  ruvi quarantine [list | add <test> | remove <test> | scan]   Skip flaky tests without blocking CI
  ruvi stats [--json]                 Test health from the local run history
  ruvi maestro <test.yaml>            Print the Maestro flow for a test (engine: maestro)
  ruvi init [--dir d]                 Add a starter test and a GitHub workflow
  ruvi serve [--port 3000] [--host 127.0.0.1] [--dir d]  Start the website at / and the dashboard at /app
  ruvi mcp                            Start the MCP server on stdio (for AI coding agents)

Run options:
  --dry-run        Check the flow and report without an app or an AI model
  --headed         Show the browser window (web and Electron)
  --video          Record a WebM video (web and Electron)
  --trace          Record a Playwright trace (artifacts/trace.zip; open with "ruvi trace <run>")
  --diagnose       Use the configured AI model to diagnose a failed run (local diagnosis is always added)
  --heal           Ask the AI model to repair failed click/fill/select/upload selectors (web and Electron)
  --tags a,b       Run only tests that have at least one of these tags (tests: [a, b])
  --browser list   Browser matrix for web tests: chromium,firefox,webkit (default: test browser or chromium)
  --viewport name  Run web tests at one viewport: desktop, tablet, phone, or WIDTHxHEIGHT
  --viewports list Run web tests at several viewports: desktop,tablet,phone
  --profile name   Use an environment profile from .ruvi/config.yaml (or set RUVI_PROFILE)
  --locale tag     Browser language or expected Electron and mobile formats, for example --locale de-DE
  --locales list   Run web tests once per locale, for example --locales de-DE,ar-SA,he-IL (RTL and pseudo included)
  --timezone name  Browser time zone for web tests, for example --timezone Europe/Berlin
  --update-baselines   Replace visual baselines with the current screenshots
  --require-baselines  Fail a visual step when no baseline exists (do not save a new one)
  --cache          Replay saved queries when the test and settings match (no model call)
  --no-cache       Never replay queries, even when the test sets cache: true
  --visual-note    Send mismatched screenshots to the configured AI model for a change note
  --no-visual-note Keep visual checks local (default)
  --parallel N     Run up to N test files at the same time (default 1)
  --retries N      Retry a failed test up to N times
  --changed        Run only tests affected by the git diff (with --base ref)
  --ai             Add AI picks to --changed (skipped in dry runs, incompatible with --shard)
  --base ref       Git ref for --changed / ruvi affected (default HEAD)
  --junit file     Write JUnit XML for CI ("-" prints it)
  --shard N/M      Split tests across CI jobs. With --changed, include tests using environment variables for stable assignment.
  --include-quarantined  Run quarantined tests too (their failures do not fail the run)
  --slack url      Post a Slack message when tests fail (or set RUVI_SLACK_WEBHOOK)
  --pr-comment     Post a summary comment on the pull request (needs GITHUB_TOKEN and GITHUB_REPOSITORY; --pr N optional)
  --json           Print the run result as JSON

Test features:
  tags: [smoke, checkout]            Filter with ruvi run --tags smoke
  browser: firefox                   chromium (default), firefox, or webkit (web tests)
  vars: { email: "a@example.com" }   Reuse values with {{email}}
  cases: [{ caseName: one, qty: 1 }] Data-driven cases: one run per item, {{qty}} filled per case
  before: [...]; after: [...]        Setup and cleanup steps (aliases: setup, cleanup; after always runs)
  mock: { url: /api/pay, status: 500, json: {...}, delayMs: 500 }   Network mocks; unmock: all
  request: { method: POST, url: /api/cart, json: {...}, expectStatus: 200, expectJson: {...}, save: token }   API testing
  a11y: {}                           Accessibility audit (web, Electron, Android, iOS); a11y: { rules: [image-alt] } limits rules
  i18n: { locale: de-DE, date: "2026-12-31", currency: { amount: 1234.5, code: EUR } }   Locale checks (with locale: de-DE)
  performance: { maxLoadMs: 2000, maxRequests: 30 }   Navigation/resource timing checks
  Environment profiles (.ruvi/config.yaml):
    profiles:
      staging:
        target: { url: "https://staging.example.com" }
        env: { API_URL: "https://staging.example.com/api" }
        vars: { tenant: "qa" }
        browser: chromium
  Error/request steps also support headers, body, expectStatus, expectBody, expectJson, timeoutMs, abort. See README.md.

Record options:
  --out file           Output YAML path (default tests/<slug>.yaml)
  --name "..."         Test name
  --headless           Do not open a window (stops after --duration, default 15 s)
  --duration N         Stop recording after N seconds
  --cdp url            Attach to a running browser (remote debugging endpoint)

Visual steps (web and Electron):
  - visual: dashboard                  Compare the screen to visual-baselines/.../dashboard.png
  - visual: { name: home, threshold: 0.5 }   Allow up to 0.5% different pixels

Explore options:
  --platform web|electron|android|ios|desktop   Default: web
  --brief "..."        What to explore (required)
  --max-cases N        Number of cases to plan (default 5)
  --max-steps N        Max steps per case (default 8)
  --save-tests         Save each explored case as a YAML test in ./tests
  --open-pr            Save the tests and open a draft pull request on GitHub (needs GITHUB_TOKEN)
  --dry-run            Simulate the report without a model or an app
  --json               Print the explore result as JSON

Export options (ruvi export — explore bugs for issue trackers):
  --format md,json     Files to write (default: both) into <explore>/exports/
  --out dir            Output folder for the exported files
  --label a,b          Extra labels for GitHub issues (default adds ruvi, bug, severity:<level>)
  --github             Create GitHub issues (needs GITHUB_TOKEN and GITHUB_REPOSITORY; uploads evidence)
  --linear             Create Linear issues (needs LINEAR_API_KEY and LINEAR_TEAM_ID; sets labels, uploads evidence)
  --no-upload-evidence  Do not upload evidence images; list their paths in the issue text instead
  --dry-run            With --github / --linear: show the issues without creating them
  --json               Print an export summary as JSON

Models:
  Local (free, private):  ollama pull qwen3-vl:8b-instruct  →  ruvi local --write
  Cloud (OpenAI-compatible): set MIDSCENE_MODEL_NAME, MIDSCENE_MODEL_API_KEY,
  MIDSCENE_MODEL_BASE_URL (and MIDSCENE_MODEL_FAMILY) in .env. See .env.example.

Platforms: web, android, ios, desktop, electron
Docs: README.md and docs/local-models.md`);
}

async function main(): Promise<void> {
  loadDotEnv();
  const argv = process.argv.slice(2);
  if (argv[0] === '--version' || argv[0] === '-v' || argv[0] === 'version') {
    console.log(`ruvi ${VERSION}`);
    return;
  }
  const args = [...argv];
  const cmd = args.length > 0 && !args[0].startsWith('-') ? args.shift()! : 'help';

  switch (cmd) {
    case 'doctor':
      await doctor();
      break;
    case 'demo':
      await demoCmd(args);
      break;
    case 'diagnose':
      await diagnoseCmd(args);
      break;
    case 'trace':
      await traceCmd(args);
      break;
    case 'regression':
      await regressionCmd(args);
      break;
    case 'reproduce':
      await reproduceCmd(args);
      break;
    case 'verify':
      await verifyCmd(args);
      break;
    case 'cluster':
      clusterCmd(args);
      break;
    case 'export-playwright':
      exportPlaywrightCmd(args);
      break;
    case 'watch':
      await watchCmd(args);
      break;
    case 'local':
      await local(args);
      break;
    case 'list':
      list(args);
      break;
    case 'run':
      await run(args);
      break;
    case 'generate':
      await generateCmd(args);
      break;
    case 'explore':
      await exploreCmd(args);
      break;
    case 'init':
      await initCmd(args);
      break;
    case 'affected':
      await affectedCmd(args);
      break;
    case 'export':
      await exportCmd(args);
      break;
    case 'inbox':
      await inboxCmd(args);
      break;
    case 'memory':
      memoryCmd(args);
      break;
    case 'cache':
      cacheCmd(args);
      break;
    case 'data':
      dataCmd(args);
      break;
    case 'knowledge':
      knowledgeCmd(args);
      break;
    case 'quarantine':
      quarantineCmd(args);
      break;
    case 'stats':
      statsCmd(args);
      break;
    case 'record':
      await recordCmd(args);
      break;
    case 'maestro':
      maestroCmd(args);
      break;
    case 'serve':
      await serve(args);
      break;
    case 'mcp':
      await startMcpServer(process.cwd());
      break;
    case 'help':
    case '--help':
    case '-h':
      help();
      break;
    default:
      throw new Error(`Unknown command "${cmd}". Run "ruvi help".`);
  }
}

main().catch((err) => {
  console.error(`Error: ${(err as Error).message}`);
  process.exit(1);
});
