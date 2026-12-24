import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { stringify } from 'yaml';
import { createDriver } from '../drivers/index.js';
import type { Driver, DriverContext } from '../drivers/base.js';
import { errorMessage } from '../drivers/util.js';
import { chatJson, errorText, resolveAiConfig, type AiConfig } from './ai.js';
import { openDraftPr } from './ci.js';
import { renderExploreHtml, renderExploreMarkdown } from './explore-report.js';
import { knowledgeSection } from './knowledge.js';
import { addMemory, memorySection } from './memory.js';
import { resolveStepVars, varText } from './vars.js';
import { describeStep, executeStep, newRunId, type CacheState } from './runner.js';
import { parseSpec, parseStep, slugify, stepToYaml, stepsForPlatform } from './spec.js';
import type { AppSnapshot, Platform, Step, StepStatus, TargetConfig } from './types.js';

export interface ExploreOptions {
  platform: Platform;
  target: TargetConfig;
  brief: string;
  maxCases?: number;
  maxSteps?: number;
  headed?: boolean;
  dryRun?: boolean;
  saveTests?: boolean;
  /** Save the cases as tests and open a draft pull request with them on GitHub. */
  openPr?: boolean;
  testsDir?: string;
  cwd?: string;
  onEvent?: (event: ExploreEvent) => void;
}

export interface ExploreEvent {
  type: 'plan' | 'case' | 'step' | 'bug' | 'log';
  message: string;
}

export interface ExploreStep {
  title: string;
  step: Step;
  status: StepStatus;
  ms: number;
  detail?: string;
  error?: string;
  screenshot?: string;
}

export type Severity = 'critical' | 'high' | 'medium' | 'low';

export interface ExploreCase {
  title: string;
  goal: string;
  steps: ExploreStep[];
  status: StepStatus;
  summary?: string;
  bugId?: string;
  savedTest?: string;
}

export interface BugReport {
  id: string;
  title: string;
  severity: Severity;
  caseTitle: string;
  expected: string;
  actual: string;
  reproSteps: string[];
  evidence: string[];
  confidence: 'confirmed' | 'suspected';
  /** true/false when the bug was checked on a second fresh run; undefined when not checked. */
  reproduced?: boolean;
}

export interface ExploreResult {
  id: string;
  brief: string;
  platform: Platform;
  target: TargetConfig;
  status: 'passed' | 'failed' | 'error';
  dryRun: boolean;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  model?: string;
  cases: ExploreCase[];
  bugs: BugReport[];
  reportHtml: string;
  reportMd: string;
  /** Draft pull request opened with --open-pr. */
  pr?: { url: string; number: number; branch: string; files: string[] };
  prError?: string;
  error?: string;
}

interface PlannedCase {
  title: string;
  goal: string;
  steps: Step[];
}

const noCache: CacheState = { data: {}, useCache: false, dirty: false };

function describeTarget(platform: Platform, target: TargetConfig): string {
  if (platform === 'web') return target.url ?? '(no url)';
  if (platform === 'electron') return target.executable ?? target.appPath ?? '(no executable)';
  if (platform === 'android') return target.appId ?? target.url ?? target.deviceId ?? '(first device)';
  if (platform === 'ios') return target.bundleId ?? target.url ?? `wda ${target.wdaHost ?? 'localhost'}:${target.wdaPort ?? 8100}`;
  return target.appPath ?? '(local desktop)';
}

function makeDriver(platform: Platform, dryRun: boolean): Driver {
  if (platform === 'web' || platform === 'electron') return createDriver(platform, { dryRun });
  return createDriver(platform, { dryRun });
}

function makeCtx(exploreDir: string, opts: ExploreOptions, log: string[]): DriverContext {
  const artifactsDir = path.join(exploreDir, 'artifacts');
  fs.mkdirSync(artifactsDir, { recursive: true });
  return {
    runDir: exploreDir,
    artifactsDir,
    timeoutMs: 20_000,
    headed: !!opts.headed,
    onLog: (line) => {
      log.push(line);
      opts.onEvent?.({ type: 'log', message: line });
    },
  };
}

/** Probe the app once to get a snapshot (web) or a screenshot (devices) for planning. */
async function probeApp(
  opts: ExploreOptions,
  exploreDir: string,
  log: string[],
): Promise<{ snapshot?: AppSnapshot; screenshot?: Buffer }> {
  const driver = makeDriver(opts.platform, !!opts.dryRun);
  try {
    await driver.init(opts.target, opts.cwd ?? process.cwd(), makeCtx(exploreDir, opts, log));
    const snapshot = driver.snapshot ? await driver.snapshot() : undefined;
    const screenshot = await driver.screenshot().catch(() => undefined);
    return { snapshot, screenshot };
  } finally {
    await driver.close().catch(() => {});
  }
}

function buildPlanPrompt(platform: Platform, brief: string, maxCases: number, maxSteps: number, snapshot?: AppSnapshot, knowledge = ''): string {
  const steps = stepsForPlatform(platform);
  const example =
    platform === 'web'
      ? '[{"title":"Search shows matching products","goal":"Search for headphones and see only headphones","steps":[{"fill":{"selector":"#search","value":"headphones"}},{"expectVisible":"text=Headphones"},{"expectNotText":"Keyboard"}]}]'
      : '[{"title":"Open settings","goal":"Open the Settings screen","steps":[{"act":"Open the Settings app"},{"assert":"The Settings screen is visible"}]}]';
  const parts: string[] = [];
  parts.push(`You are a QA engineer planning an exploratory test session (a bug bash) for this product.`);
  parts.push(`Product brief: ${brief}`);
  if (knowledge) parts.push(knowledge);
  parts.push(`Platform: ${platform}. Target: ${describeTarget(platform, snapshot ? { url: snapshot.url } : {})}`);
  if (snapshot) {
    parts.push('');
    parts.push(`Page title: ${snapshot.title}`);
    parts.push(`Page URL: ${snapshot.url}`);
    parts.push('Visible text (truncated):');
    parts.push(snapshot.text.slice(0, 3500));
    parts.push('');
    parts.push('Interactive elements (selector | role | name):');
    parts.push(snapshot.elements.slice(0, 90).map((e) => `${e.selector} | ${e.role} | ${e.name}`).join('\n'));
    parts.push('');
    parts.push('Use these selectors for deterministic steps (click, fill, expectVisible, expectHidden). Prefer selectors from the list above.');
  } else {
    parts.push('');
    parts.push('No DOM is available. Prefer plain-English steps such as act, tap, input, assert and query.');
  }
  parts.push('');
  parts.push(`Plan ${maxCases} distinct test cases. Focus on core flows, input validation, edge cases, and error states. Each case needs at most ${maxSteps} steps.`);
  parts.push(`Allowed step names: ${steps.join(', ')}.`);
  if (platform === 'web' || platform === 'electron') {
    parts.push('Step shapes: {"goto":"url"}, {"click":"selector"}, {"fill":{"selector":"...","value":"..."}}, {"press":"Enter"}, {"expectText":"..."}, {"expectNotText":"..."}, {"expectVisible":"selector"}, {"expectHidden":"selector"}, {"wait":500}, {"act":"plain English goal"}, {"tap":"plain English target"}, {"input":{"prompt":"field","value":"text"}}, {"assert":"plain English check"}, {"query":{"prompt":"what to read","name":"result"}}.');
  } else {
    parts.push('Step shapes: {"launch":"app id or url"}, {"wait":500}, {"act":"plain English goal"}, {"tap":"plain English target"}, {"input":{"prompt":"field","value":"text"}}, {"assert":"plain English check"}, {"query":{"prompt":"what to read","name":"result"}}.');
  }
  parts.push(`Every case must end with at least one assert or expect* step.`);
  parts.push(`Reply as JSON: {"cases":[{"title":"...","goal":"...","steps":[...]}]}. Example: {"cases":${example}}`);
  return parts.join('\n');
}

function parsePlan(raw: unknown, platform: Platform, maxCases: number, maxSteps: number): PlannedCase[] {
  const casesRaw = (raw as { cases?: unknown })?.cases;
  if (!Array.isArray(casesRaw)) return [];
  const allowed = new Set(stepsForPlatform(platform));
  const out: PlannedCase[] = [];
  for (const item of casesRaw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as { title?: unknown; goal?: unknown; steps?: unknown };
    // Never run only a prefix. An intermediate check may just be a precondition.
    if (!Array.isArray(obj.steps) || obj.steps.length > maxSteps) continue;
    const steps: Step[] = [];
    let malformed = false;
    for (let i = 0; i < obj.steps.length; i++) {
      try {
        steps.push(parseStep(obj.steps[i], i));
      } catch {
        // A malformed step must not be dropped silently: reject the whole case.
        malformed = true;
        break;
      }
    }
    if (malformed || steps.some((step) => !allowed.has(step.kind))) continue;
    const last = steps.at(-1);
    if (!last || !(last.kind === 'assert' || last.kind.startsWith('expect'))) continue;
    out.push({
      title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : `Case ${out.length + 1}`,
      goal: typeof obj.goal === 'string' ? obj.goal.trim() : '',
      steps,
    });
    if (out.length >= maxCases) break;
  }
  return out;
}

function fallbackPlan(brief: string): PlannedCase[] {
  return [
    {
      title: `Smoke check: ${brief.slice(0, 60)}`,
      goal: brief,
      steps: [{ kind: 'assert', prompt: brief }],
    },
  ];
}

interface Triage {
  isBug?: boolean;
  title?: string;
  severity?: string;
  expected?: string;
  actual?: string;
}

async function triageFailure(
  cfg: AiConfig,
  opts: ExploreOptions,
  planned: PlannedCase,
  executed: ExploreStep[],
  failed: ExploreStep,
  screenshot?: Buffer,
): Promise<Triage | undefined> {
  const history = executed
    .map((s, i) => `${i + 1}. ${s.status.toUpperCase()} ${s.title}${s.error ? ` — ${s.error.slice(0, 200)}` : ''}`)
    .join('\n');
  const prompt = `An exploratory test case failed. Decide if this is a product bug or a test problem.
Product brief: ${opts.brief}${knowledgeSection(opts.cwd)}${memorySection(opts.cwd)}
Platform: ${opts.platform}
Case: ${planned.title} — ${planned.goal}
Steps run:
${history}
Failed step: ${failed.title}
Error: ${(failed.error ?? '').slice(0, 500)}

If the app did not do what a reasonable user expects, it is a bug. If the case itself was wrong (bad selector, wrong assumption, test data), it is not a bug.
Reply as JSON: {"isBug": true, "title": "short bug title", "severity": "critical|high|medium|low", "expected": "what should happen", "actual": "what happened", "repro": ["step 1", "step 2"], "confidence": "confirmed|suspected"}`;
  try {
    const res = await chatJson<Record<string, unknown>>(cfg, [
      { role: 'system', content: 'You triage failed UI test steps into product bugs or test problems. Reply with JSON only.' },
      { role: 'user', content: prompt, images: screenshot ? [screenshot] : undefined },
    ]);
    if (!res || typeof res.isBug !== 'boolean') return undefined;
    // The model can return well-formed JSON with individual fields of the wrong type.
    const text = (value: unknown) => typeof value === 'string' ? value.trim() : undefined;
    return {
      isBug: res.isBug,
      title: text(res.title),
      severity: text(res.severity),
      expected: text(res.expected),
      actual: text(res.actual),
    };
  } catch {
    return undefined;
  }
}

function normalizeSeverity(value: string | undefined, fallback: Severity): Severity {
  const v = (value ?? '').toLowerCase();
  if (v === 'critical' || v === 'high' || v === 'medium' || v === 'low') return v;
  return fallback;
}

// Compare the entire diagnostic. The number of repeated Playwright polls is
// scheduling noise, but the locator, underlying reason and call log must match.
function errorSignature(err: string | undefined): string {
  let inCallLog = false;
  return String(err ?? '')
    .replace(/\u001b\[[0-9;]*m/g, '')
    .split(/\r?\n/)
    .map((line) => {
      const text = line.replace(/[ \t]+/g, ' ').trim();
      if (text === 'Call log:') inCallLog = true;
      return inCallLog ? text.replace(/^\d+ × /, '- ') : text;
    })
    .filter(Boolean)
    .join('\n');
}

function isInfrastructureError(err: string | undefined): boolean {
  // Only the diagnostic header identifies the failure. The remaining lines
  // can contain application text or locators such as getByText('Session closed').
  const header = errorSignature(err).split('\n', 1)[0]
    .replace(/^(?:(?:\w+Error|Error|(?:page|locator|frame|browserContext)\.\w+):\s*)+/i, '');
  return (
    /^(?:the )?(?:target (?:page, context or browser|page|browser|context)|target|browser|page|context|session|connection)(?: has been| was| is)? (?:closed|disconnected|crashed|crash)\b/i.test(header) ||
    /^(?:renderer crash|execution context was destroyed|frame was detached|protocol error|browser failed to start|failed to launch|could not start the app|browserType\.launch)/i.test(header) ||
    /^(?:net::ERR_|NS_ERROR_|(?:connect |read |write )?(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN)|socket hang up|getaddrinfo|spawn ENOENT)/i.test(header) ||
    /^(?:playwright|executable)\b.*(?:not installed|not found|does not exist)/i.test(header) ||
    /^(?:navigation (?:timeout|failed)|timeout .*navigation|AI \w+ step timed out)/i.test(header) ||
    /^(?:TimeoutError: )?(?:page|frame)\.(?:goto|waitForNavigation):\s*(?:timeout|net::ERR_)/i.test(err ?? '')
  );
}

function saveCaseAsTest(
  opts: ExploreOptions,
  planned: PlannedCase,
  caseIndex: number,
): string | undefined {
  const cwd = opts.cwd ?? process.cwd();
  const testsDir = path.resolve(cwd, opts.testsDir ?? 'tests');
  // Saving only the executed prefix of a failed case can discard the final assertion.
  const steps = planned.steps.map(stepToYaml);
  if (steps.length === 0) return undefined;
  // Resolve a relative web URL from the explore working folder, so the test
  // still works after it is saved in the tests folder.
  const target: TargetConfig = { ...opts.target };
  if (opts.platform === 'web' && target.url && !/^[a-z][a-z0-9+.-]*:/i.test(target.url)) {
    target.url = path.resolve(cwd, target.url);
  } else if (opts.platform === 'electron' && target.executable && !path.isAbsolute(target.executable)) {
    target.executable = path.resolve(cwd, target.executable);
  } else if (opts.platform === 'desktop' && target.appPath && !path.isAbsolute(target.appPath)) {
    target.appPath = path.resolve(cwd, target.appPath);
  }
  const doc = {
    name: planned.title,
    platform: opts.platform,
    target,
    steps,
  };
  const base = `explore-${slugify(planned.title)}-${caseIndex + 1}`;
  let file = path.join(testsDir, `${base}.yaml`);
  const text = stringify(doc);
  try {
    parseSpec(text, file);
  } catch {
    return undefined;
  }
  fs.mkdirSync(testsDir, { recursive: true });
  let n = 2;
  while (fs.existsSync(file)) {
    file = path.join(testsDir, `${base}-${n}.yaml`);
    n++;
  }
  fs.writeFileSync(file, text);
  return path.relative(cwd, file);
}

/** Build a target config from one positional value (URL, app id, executable, bundle id, or app path). */
export function exploreTarget(platform: Platform, value?: string): TargetConfig {
  if (platform === 'web') return { url: value };
  if (platform === 'electron') return { executable: value };
  if (platform === 'android') return value ? { appId: value } : {};
  if (platform === 'ios') return value ? { bundleId: value } : {};
  return value ? { appPath: value } : {};
}

export function findExploreResults(cwd = process.cwd()): ExploreResult[] {
  const root = path.resolve(cwd, 'explores');
  if (!fs.existsSync(root)) return [];
  const out: ExploreResult[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name === '.' || entry.name === '..' || !/^[A-Za-z0-9._-]+$/.test(entry.name)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(root, entry.name, 'result.json'), 'utf8')) as ExploreResult;
      if (data && typeof data === 'object') {
        // The folder name is authoritative. Do not trust an id inside a JSON file.
        out.push({ ...data, id: entry.name });
      }
    } catch {
      // skip incomplete explores
    }
  }
  return out.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
}

/**
 * AI bug bash. Plan test cases from a brief, run them against the app, triage
 * failures, and write a bug report with screenshot evidence.
 */
export async function explore(opts: ExploreOptions): Promise<ExploreResult> {
  const cwd = opts.cwd ?? process.cwd();
  const startedAt = new Date();
  const id = newRunId(startedAt);
  const exploreDir = path.join(cwd, 'explores', id);
  const artifactsDir = path.join(exploreDir, 'artifacts');
  fs.mkdirSync(artifactsDir, { recursive: true });

  const maxCases = Math.max(1, Math.min(20, opts.maxCases ?? 5));
  const maxSteps = Math.max(1, Math.min(25, opts.maxSteps ?? 8));
  const dryRun = !!opts.dryRun;
  const log: string[] = [];
  const emit = (event: ExploreEvent) => opts.onEvent?.(event);

  const result: ExploreResult = {
    id,
    brief: opts.brief,
    platform: opts.platform,
    target: opts.target,
    status: 'error',
    dryRun,
    startedAt: startedAt.toISOString(),
    endedAt: startedAt.toISOString(),
    durationMs: 0,
    cases: [],
    bugs: [],
    reportHtml: 'report.html',
    reportMd: 'report.md',
  };

  const finish = () => {
    const endedAt = new Date();
    result.endedAt = endedAt.toISOString();
    result.durationMs = endedAt.getTime() - startedAt.getTime();
    fs.writeFileSync(path.join(exploreDir, 'result.json'), JSON.stringify(result, null, 2));
    fs.writeFileSync(path.join(exploreDir, 'report.md'), renderExploreMarkdown(result));
    fs.writeFileSync(path.join(exploreDir, 'report.html'), renderExploreHtml(result));
    return result;
  };

  try {
    if (!opts.brief || !opts.brief.trim()) {
      throw new Error('A brief is required. Example: ruvi explore https://shop.example.com --brief "Buy a product and check out".');
    }
    if (opts.platform === 'web' && !opts.target.url) {
      throw new Error('explore on web needs a URL. Example: ruvi explore https://shop.example.com --brief "...".');
    }
    if (!dryRun && opts.platform === 'electron' && !opts.target.executable && !opts.target.appPath) {
      throw new Error('explore on Electron needs an app path. Use: ruvi explore <executable> --platform electron --brief "...".');
    }

    const cfg = dryRun ? undefined : await resolveAiConfig();
    if (!dryRun && !cfg) {
      throw new Error(
        'explore needs a vision model to plan cases and triage failures. Start Ollama and run "ollama pull qwen3-vl:8b-instruct" (then "ruvi local --write"), or set MIDSCENE_MODEL_* in .env. For a flow check without a model, add --dry-run.',
      );
    }
    result.model = cfg?.model;

    emit({ type: 'plan', message: `Checking the app at ${describeTarget(opts.platform, opts.target)}...` });
    const probe = await probeApp(opts, exploreDir, log);

    let planned: PlannedCase[];
    if (!cfg) {
      planned = fallbackPlan(opts.brief);
      emit({ type: 'plan', message: 'Dry run: using a simulated case (no model call).' });
    } else {
      emit({ type: 'plan', message: `${cfg.model}: planning ${maxCases} test cases from the brief...` });
      const rawPlan = await chatJson<unknown>(cfg, [
        { role: 'system', content: 'You plan exploratory UI tests and reply with JSON only.' },
        {
          role: 'user',
          content: buildPlanPrompt(opts.platform, opts.brief, maxCases, maxSteps, probe.snapshot, knowledgeSection(cwd) + memorySection(cwd)),
          images: !probe.snapshot && probe.screenshot ? [probe.screenshot] : undefined,
        },
      ]);
      planned = parsePlan(rawPlan, opts.platform, maxCases, maxSteps);
      if (planned.length === 0) {
        throw new Error(`The AI model did not return a usable test plan. Each case needs at most ${maxSteps} supported ${opts.platform} steps and a final check. Try a narrower brief or increase --max-steps.`);
      }
      emit({ type: 'plan', message: `Planned ${planned.length} case(s).` });
    }

    const runCase = async (plan: PlannedCase, tag: string) => {
      const exec: ExploreCase = { title: plan.title, goal: plan.goal, steps: [], status: 'passed' };
      const driver = makeDriver(opts.platform, dryRun);
      const caseVars: Record<string, string> = {};
      // Keep resolved values private to the replay comparison. Reports and
      // saved tests retain the original templates for future executions.
      const resolvedSteps: Step[] = [];
      let initError: string | undefined;
      try {
        await driver.init(opts.target, cwd, makeCtx(exploreDir, opts, log));
        for (let si = 0; si < plan.steps.length; si++) {
          const step = plan.steps[si];
          const t0 = Date.now();
          const es: ExploreStep = { title: describeStep(step), step, status: 'skipped', ms: 0 };
          try {
            const resolved = resolveStepVars(step, caseVars);
            resolvedSteps.push(resolved);
            const outcome = await executeStep(driver, resolved, noCache, opts.platform, { heal: false, dryRun });
            es.status = 'passed';
            if (outcome.detail) es.detail = outcome.detail;
            if (outcome.queryName) caseVars[outcome.queryName] = varText(outcome.value);
          } catch (err) {
            es.status = 'failed';
            es.error = errorMessage(err);
            try {
              const shot = await driver.screenshot();
              if (shot && shot.length > 0) {
                const rel = `artifacts/${tag}-step-${String(si + 1).padStart(2, '0')}.png`;
                fs.writeFileSync(path.join(exploreDir, rel), shot);
                es.screenshot = rel;
              }
            } catch {
              // screenshot is best-effort
            }
          } finally {
            es.ms = Date.now() - t0;
          }
          exec.steps.push(es);
          emit({
            type: 'step',
            message: `  ${es.status === 'passed' ? 'PASS' : 'FAIL'} ${es.title}${es.error ? ` — ${es.error.slice(0, 160)}` : ''}`,
          });
          if (es.status === 'failed') {
            exec.status = 'failed';
            break;
          }
        }
        // A case can only pass when every planned step ran and passed.
        if (exec.status !== 'failed' && (exec.steps.length !== plan.steps.length || exec.steps.some((s) => s.status !== 'passed'))) {
          exec.status = 'failed';
          exec.summary = 'The case did not finish all planned steps.';
        }
        // Final screenshot as evidence, even when all steps passed.
        try {
          const finalShot = await driver.screenshot();
          if (finalShot && finalShot.length > 0) {
            const rel = `artifacts/${tag}-final.png`;
            fs.writeFileSync(path.join(exploreDir, rel), finalShot);
            if (exec.steps.length === 0) exec.summary = 'No steps ran.';
          }
        } catch {
          // best-effort evidence
        }
      } catch (err) {
        initError = errorMessage(err);
      } finally {
        await driver.close().catch(() => {});
      }
      if (initError) {
        exec.status = 'failed';
        exec.summary = `Could not start the app: ${initError}`;
        emit({ type: 'case', message: `  blocked: ${initError}` });
      }
      return { exec, resolvedSteps };
    };

    for (let ci = 0; ci < planned.length; ci++) {
      const plan = planned[ci];
      const caseNo = String(ci + 1).padStart(2, '0');
      emit({ type: 'case', message: `Case ${ci + 1}/${planned.length}: ${plan.title}` });
      const { exec, resolvedSteps } = await runCase(plan, `case-${caseNo}`);

      if (exec.status === 'failed' && exec.steps.length > 0) {
        const failed = exec.steps[exec.steps.length - 1];
        const evidence = exec.steps.map((s) => s.screenshot).filter((s): s is string => !!s);
        let triage: Triage | undefined;
        if (cfg) {
          emit({ type: 'plan', message: `  Triaging failure: ${failed.title}` });
          let shotBuf: Buffer | undefined;
          if (failed.screenshot) {
            try {
              shotBuf = fs.readFileSync(path.join(exploreDir, failed.screenshot));
            } catch {
              shotBuf = undefined;
            }
          }
          triage = await triageFailure(cfg, opts, plan, exec.steps, failed, shotBuf);
        }
        const isBug = triage?.isBug === true;
        if (isInfrastructureError(failed.error)) {
          exec.summary = 'The failure looks like a browser or infrastructure error, not a product bug.';
          emit({ type: 'log', message: `  Not a bug: ${exec.summary}` });
        } else if (isBug) {
          // Run the same case again on a fresh app session to confirm the bug.
          let reproduced: boolean | undefined;
          if (cfg && !dryRun) {
            emit({ type: 'plan', message: `  Checking the bug again on a fresh session: ${plan.title}` });
            const { exec: again, resolvedSteps: replaySteps } = await runCase(plan, `repro-${caseNo}`);
            const failedIdx = exec.steps.length - 1;
            const againIdx = again.steps.findIndex((s) => s.status === 'failed');
            const againFailed = againIdx >= 0 ? again.steps[againIdx] : undefined;
            // A reproduction needs the same step at the same position, the same definition,
            // the same error, and no browser/network failure on the second run.
            reproduced =
              again.status === 'failed' &&
              !!againFailed &&
              againIdx === failedIdx &&
              againFailed.title === failed.title &&
              JSON.stringify(replaySteps) === JSON.stringify(resolvedSteps) &&
              !isInfrastructureError(againFailed.error) &&
              errorSignature(failed.error) !== '' &&
              errorSignature(againFailed.error) === errorSignature(failed.error);
            if (reproduced) {
              const shots = again.steps.map((s) => s.screenshot).filter((s): s is string => !!s);
              if (shots.length > 0) evidence.push(shots[shots.length - 1]);
            }
            emit({ type: 'log', message: `  ${reproduced ? 'Reproduced' : 'Not reproduced'} on the second run.` });
          }
          const bugNo = result.bugs.length + 1;
          const bug: BugReport = {
            id: `BUG-${bugNo}`,
            title: triage?.title || `Failed: ${failed.title}`,
            severity: normalizeSeverity(triage?.severity, 'medium'),
            caseTitle: plan.title,
            expected: triage?.expected || plan.goal || 'The step should succeed.',
            actual: triage?.actual || failed.error || 'The step failed.',
            reproSteps: exec.steps.map((s) => s.title),
            evidence,
            confidence: reproduced === true && triage?.isBug === true ? 'confirmed' : 'suspected',
            reproduced,
          };
          result.bugs.push(bug);
          exec.bugId = bug.id;
          emit({
            type: 'bug',
            message: `  ${bug.id} [${bug.severity}] ${bug.title}${reproduced === true ? ' (reproduced)' : reproduced === false ? ' (not reproduced)' : ''}`,
          });
        } else {
          exec.summary = triage
            ? triage.actual || 'The failure looks like a test problem, not a product bug.'
            : 'No product bug was confirmed: the failure could not be triaged as a bug.';
          emit({ type: 'log', message: `  Not a bug: ${exec.summary}` });
        }
      } else if (exec.status !== 'failed' && exec.steps.length === 0) {
        exec.status = 'failed';
        exec.summary = 'The plan had no runnable steps.';
      } else if (exec.status !== 'failed') {
        exec.summary = 'All steps passed.';
      }

      if (opts.saveTests || (opts.openPr && !dryRun)) {
        try {
          const saved = saveCaseAsTest(opts, plan, ci);
          if (saved) exec.savedTest = saved;
        } catch {
          // saving is optional
        }
      }
      result.cases.push(exec);
    }

    if (opts.openPr && dryRun) {
      result.prError = '--open-pr cannot be used with --dry-run.';
    } else if (opts.openPr) {
      const files = result.cases
        .filter((c) => c.savedTest)
        .map((c) => ({ path: c.savedTest!, content: fs.readFileSync(path.resolve(cwd, c.savedTest!), 'utf8') }));
      if (files.length === 0) {
        result.prError = 'No test files were saved, so there is nothing to put in a pull request.';
        emit({ type: 'log', message: `Could not open the draft pull request: ${result.prError}` });
      } else {
        try {
          const branch = `ruvi/explore-${id.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}`;
          const summary = [
            `${result.cases.length} case(s), ${result.bugs.length} bug(s) found by RUVI explore.`,
            '',
            `Brief: ${opts.brief}`,
            '',
            ...result.cases.map((c) => `- ${c.title} — ${c.status}${c.savedTest ? ` (\`${c.savedTest}\`)` : ''}`),
          ];
          for (const b of result.bugs) summary.push(`- ${b.id} [${b.severity}] ${b.title}`);
          result.pr = await openDraftPr({
            branch,
            title: `RUVI explore: ${opts.brief.slice(0, 60)}`,
            body: `${summary.join('\n')}\n\nThis draft pull request was opened by RUVI explore (${id}).`,
            files,
          });
          emit({ type: 'log', message: `Draft pull request: ${result.pr.url}` });
        } catch (err) {
          result.prError = errorText(err);
          emit({ type: 'log', message: `Could not open the draft pull request: ${result.prError}` });
        }
      }
    }

    const noStepRan = result.cases.length === 0 || !result.cases.some((c) => c.steps.length > 0);
    const caseFailed = result.cases.some((c) => c.status !== 'passed');
    result.status = result.bugs.length > 0 || caseFailed || noStepRan ? 'failed' : 'passed';
    if (cfg && !dryRun) {
      try {
        const bugTitles = result.bugs.map((b) => b.title).join('; ');
        addMemory(
          'explore',
          `Explore "${opts.brief.slice(0, 90)}" on ${describeTarget(opts.platform, opts.target)}: ${result.cases.length} case(s), ${result.bugs.length} bug(s)${bugTitles ? ` (${bugTitles})` : ''}.`,
          cwd,
        );
        for (const c of result.cases) {
          if (c.summary && c.summary !== 'All steps passed.' && !c.bugId) {
            addMemory('explore', `Explore case "${c.title}" failed but looked like a test problem: ${c.summary}`, cwd);
          }
        }
      } catch {
        // memory is best-effort
      }
    }
  } catch (err) {
    result.status = 'error';
    result.error = errorText(err);
    emit({ type: 'log', message: result.error });
  }

  return finish();
}

export function newExploreId(): string {
  return `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
}
