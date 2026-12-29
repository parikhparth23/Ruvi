import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createDriver } from '../drivers/index.js';
import type { Driver, DriverContext } from '../drivers/base.js';
import { errorMessage, sleep } from '../drivers/util.js';
import { createAiUsageSession, runWithAiUsage, summarizeAiUsage, type UsageCollector } from './ai.js';
import { formatA11yIssues } from './a11y.js';
import { cacheFile, loadCache, pruneCache, saveCache, stepCacheKey, type CacheData } from './cache.js';
import { describeNetwork, networkParts } from './network.js';
import { formatI18nIssues, i18nNeedsLocale } from './i18n.js';
import { diagnoseRun } from './diagnose.js';
import { recordHistory } from './health.js';
import { runMaestro } from './maestro.js';
import { addMemory } from './memory.js';
import { formatPerformance, performanceViolations } from './performance.js';
import { Redactor } from './redact.js';
import { fetchEmail, fetchSms } from './providers.js';
import { renderReportHtml, renderRunMarkdown } from './report.js';
import { activateProfile, applyProfile } from './profiles.js';
import { describeStep, expandSpecCases, loadSpec } from './spec.js';
import { resolveStepVars, varText } from './vars.js';
import { baselineFile, compareVisual, savePendingVisual, type VisualContext } from './visual.js';
import { describeVisualChange } from './visual-note.js';
import type { BrowserName, HealInfo, Platform, RunResult, Step, StepResult, TestSpec, ViewportConfig } from './types.js';

export { describeStep };

// Mask user-provided content while keeping status values and artifact paths usable.
// A one-character field value can also occur in every timestamp and step number.
function redactStep(sr: StepResult, redactor: Redactor): void {
  if (!redactor.active) return;
  const { kind } = sr.step;
  redactor.apply(sr.step);
  sr.step.kind = kind;
  sr.title = redactor.text(sr.title);
  if (sr.detail) sr.detail = redactor.text(sr.detail);
  if (sr.error) sr.error = redactor.text(sr.error);
  if (sr.pageUrl) sr.pageUrl = redactor.text(sr.pageUrl);
  if (sr.pageText) sr.pageText = redactor.text(sr.pageText);
  if (sr.healed) redactor.apply(sr.healed);
}

/** Add an actionable hint for AI step errors that have a known fix. */
function stepError(err: unknown): string {
  const msg = errorMessage(err);
  if (/exceeds the available context size/i.test(msg)) {
    return `${msg}\nHint: Ollama's default context is 4096 tokens and this AI step needs more. Restart Ollama with OLLAMA_CONTEXT_LENGTH=16384, then run again.`;
  }
  return msg;
}

export interface RunOptions {
  dryRun?: boolean;
  headed?: boolean;
  /** true = replay and fill the cache, false = never use the cache, undefined = use the spec setting (off by default). */
  cache?: boolean;
  /** On retry, bypass saved answers and replace them only if this run passes. */
  refreshCache?: boolean;
  /** Record a WebM video of web and Electron runs (artifacts/video.webm). */
  video?: boolean;
  /** On web and Electron, ask the AI model for a new selector when a selector step fails. */
  heal?: boolean;
  /** Ask the configured AI model to describe what changed on a visual mismatch. Off by default. */
  visualNote?: boolean;
  /** Browser override for web tests. */
  browser?: BrowserName;
  /** Viewport override for web and Electron tests. */
  viewport?: ViewportConfig;
  /** Locale for web contexts and i18n checks, for example "de-DE". */
  locale?: string;
  /** Time zone override for web tests, for example "Europe/Berlin". */
  timezone?: string;
  /** Record a Playwright trace (artifacts/trace.zip). */
  trace?: boolean;
  /** Use a configured AI model to diagnose a failed run (adds result.diagnosis). */
  diagnose?: boolean;
  /** Environment profile name, recorded in the result. */
  profile?: string;
  /** Replace existing visual baselines with the current screenshots. */
  updateBaselines?: boolean;
  /** Fail a visual step when its baseline does not exist yet (do not save a new one). */
  requireBaselines?: boolean;
  /** Verification retries keep the original failure as the next retry's reference. */
  recordFailure?: boolean;
  artifactsRoot?: string;
  cwd?: string;
  onStep?: (step: StepResult) => void;
  onLog?: (line: string) => void;
}

export interface CacheState {
  data: CacheData;
  useCache: boolean;
  dirty: boolean;
  /** Test fingerprint (the run specHash). Cache keys include it, so a changed test or setting runs again. */
  scope?: string;
}

export interface StepOutcome {
  detail?: string;
  cached?: boolean;
  queryName?: string;
  value?: unknown;
  healed?: HealInfo;
}

function required<K extends keyof Driver>(driver: Driver, key: K, kind: string, platform: Platform): NonNullable<Driver[K]> {
  const fn = driver[key];
  if (typeof fn !== 'function') {
    throw new Error(
      `The "${kind}" step is not supported on "${platform}". Use a plain-English step (act, tap, input, assert) on this platform.`,
    );
  }
  return fn as NonNullable<Driver[K]>;
}

function hasSecret(step: Step): boolean {
  return 'secret' in step && step.secret === true;
}

function preview(value: unknown): string {
  if (value === undefined) return '';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 140 ? `${text.slice(0, 137)}...` : text;
}

/** Run a selector step. With heal on, ask the AI model for a new selector and retry once. */
async function withHeal(
  driver: Driver,
  kind: string,
  selector: string,
  heal: boolean,
  run: (sel: string) => Promise<void>,
): Promise<{ healed?: HealInfo }> {
  try {
    await run(selector);
    return {};
  } catch (err) {
    if (!heal || typeof driver.heal !== 'function') throw err;
    const first = errorMessage(err);
    const info = await driver.heal(kind, selector, first);
    if (!info) throw err;
    try {
      await run(info.to);
      return { healed: info };
    } catch (retryErr) {
      throw new Error(
        `The original selector "${selector}" failed (${first.slice(0, 160)}). Healed selector "${info.to}" also failed: ${errorMessage(retryErr)}`,
      );
    }
  }
}

export async function executeStep(
  driver: Driver,
  rawStep: Step,
  cache: CacheState,
  platform: Platform,
  opts: {
    heal?: boolean;
    visual?: VisualContext;
    vars?: Record<string, string>;
    dryRun?: boolean;
    redactor?: Redactor;
    runStartedAt?: number;
    /** Base URL for relative `request` steps. */
    baseUrl?: string;
    /** Optional AI note that describes a visual mismatch (baseline, current). */
    visualNote?: (baseline: Buffer, current: Buffer) => Promise<string | undefined>;
    /** Effective test locale, used by the i18n step when the step has none. */
    locale?: string;
  } = {},
): Promise<StepOutcome> {
  // Fill {{name}} values captured by earlier query / email / sms steps.
  const step =
    opts.vars && Object.keys(opts.vars).length > 0 ? (resolveStepVars(rawStep, opts.vars) as Step) : rawStep;
  const heal = !!opts.heal;
  // Register secret values before the step runs, so errors and logs hide them.
  if (hasSecret(step) && opts.redactor && 'value' in step && typeof step.value === 'string') {
    opts.redactor.add(step.value);
  }

  switch (step.kind) {
    case 'wait':
      await sleep(step.ms);
      return {};
    case 'goto':
      await required(driver, 'goto', 'goto', platform).call(driver, step.url);
      return {};
    case 'launch':
      await required(driver, 'launch', 'launch', platform).call(driver, step.target);
      return {};
    case 'click': {
      const click = required(driver, 'click', 'click', platform);
      return await withHeal(driver, 'click', step.selector, heal, (sel) => click.call(driver, sel));
    }
    case 'fill': {
      const fill = required(driver, 'fill', 'fill', platform);
      return await withHeal(driver, 'fill', step.selector, heal, (sel) => fill.call(driver, sel, step.value));
    }
    case 'select': {
      const select = required(driver, 'select', 'select', platform);
      return await withHeal(driver, 'select', step.selector, heal, (sel) => select.call(driver, sel, step.value));
    }
    case 'upload': {
      const upload = required(driver, 'upload', 'upload', platform);
      return await withHeal(driver, 'upload', step.selector, heal, (sel) => upload.call(driver, sel, step.files));
    }
    case 'download': {
      const download = required(driver, 'download', 'download', platform);
      const done = await download.call(driver, step.selector);
      return { detail: `saved ${done.file}` };
    }
    case 'drag': {
      await required(driver, 'drag', 'drag', platform).call(driver, step.from, step.to);
      return {};
    }
    case 'press':
      await required(driver, 'press', 'press', platform).call(driver, step.key);
      return {};
    case 'expectText':
      await required(driver, 'expectText', 'expectText', platform).call(driver, step.text);
      return {};
    case 'expectNotText':
      await required(driver, 'expectNotText', 'expectNotText', platform).call(driver, step.text);
      return {};
    case 'expectVisible':
      // Never heal expect* steps: a removed element must fail, not move to another selector.
      await required(driver, 'expectVisible', 'expectVisible', platform).call(driver, step.selector);
      return {};
    case 'expectHidden':
      await required(driver, 'expectHidden', 'expectHidden', platform).call(driver, step.selector);
      return {};
    case 'use':
      throw new Error(
        `The "use" step was not expanded (module "${step.module}"). Run the test with "ruvi run" so modules in the modules folder are loaded.`,
      );
    case 'email': {
      if (opts.dryRun) return { detail: 'simulated email wait', queryName: step.name, value: 'dry-run' };
      const res = await fetchEmail({
        since: opts.runStartedAt,
        to: step.to,
        from: step.from,
        subject: step.subject,
        regex: step.regex,
        timeoutMs: step.timeoutMs,
      });
      return {
        detail: `email "${preview(res.message.subject)}"${step.regex ? ` → ${preview(res.value)}` : ''}`,
        queryName: step.name,
        value: res.value,
      };
    }
    case 'sms': {
      if (opts.dryRun) return { detail: 'simulated SMS wait', queryName: step.name, value: 'dry-run' };
      const res = await fetchSms({ from: step.from, regex: step.regex, timeoutMs: step.timeoutMs, since: opts.runStartedAt });
      return {
        detail: `SMS from ${preview(res.message.from)}${step.regex ? ` → ${preview(res.value)}` : ''}`,
        queryName: step.name,
        value: res.value,
      };
    }
    case 'act':
      await required(driver, 'aiAct', 'act', platform).call(driver, step.prompt);
      return {};
    case 'tap':
      await required(driver, 'aiTap', 'tap', platform).call(driver, step.prompt);
      return {};
    case 'input':
      await required(driver, 'aiInput', 'input', platform).call(driver, step.prompt, step.value);
      return {};
    case 'assert':
      await required(driver, 'aiAssert', 'assert', platform).call(driver, step.prompt);
      return {};
    case 'query': {
      // Keep repeated prompts at different points in the flow independent.
      const key = !opts.dryRun && !opts.redactor?.active && cache.useCache && cache.scope
        ? stepCacheKey(platform, step, cache.scope, opts.visual?.stepIndex)
        : undefined;
      if (key && cache.data[key] && Object.hasOwn(cache.data[key], 'value')) {
        const value = cache.data[key].value;
        return { detail: preview(value), queryName: step.name, value, cached: true };
      }
      const value = await required(driver, 'aiQuery', 'query', platform).call(driver, step.prompt);
      if (key && value !== undefined) {
        cache.data[key] = { value, savedAt: new Date().toISOString() };
        cache.dirty = true;
      }
      return { detail: preview(value), queryName: step.name, value };
    }
    case 'visual': {
      const visual = opts.visual;
      if (!visual) {
        throw new Error('The "visual" step only runs inside "ruvi run" on web and Electron.');
      }
      if (visual.dryRun) return { detail: 'simulated visual check (no screenshot taken)' };
      if (platform !== 'web' && platform !== 'electron') {
        throw new Error('The "visual" step is only supported on "web" and "electron".');
      }
      const shot = driver.visualScreenshot
        ? await driver.visualScreenshot({ mask: step.mask, clip: step.clip }).catch(() => undefined)
        : await driver.screenshot();
      if (!shot || shot.length === 0) throw new Error('Cannot take a screenshot for the visual step.');
      const res = compareVisual(visual, step.name, step.threshold ?? 0.1, shot);
      if (res.status === 'missing') {
        throw new Error(
          `No visual baseline for "${step.name}" (${res.baselineRel}) and --require-baselines is on. Run once without --require-baselines, or use --update-baselines, to create it.`,
        );
      }
      if (res.status === 'mismatch') {
        const err = new Error(`Visual mismatch for "${step.name}": ${res.detail}`) as Error & {
          diffPath?: string;
          actualPath?: string;
          visualNote?: string;
        };
        err.diffPath = res.diffRel;
        try {
          const pending = savePendingVisual(visual, step.name, shot, res);
          err.actualPath = pending.actualRel;
          err.message += `\nPending baseline approval: ${pending.id}`;
        } catch {
          // pending approval is best-effort
        }
        // An AI note explains what changed in plain words. It is best-effort
        // and never changes the failed result.
        if (opts.visualNote) {
          try {
            const baselineBuf = fs.readFileSync(baselineFile(visual.spec.file, step.name, visual.cwd));
            if (baselineBuf.length > 0 && baselineBuf.length + shot.length < 8_000_000) {
              const note = await opts.visualNote(baselineBuf, shot);
              if (note) err.visualNote = note;
            }
          } catch {
            // the change note is optional
          }
        }
        throw err;
      }
      return { detail: res.detail };
    }
    case 'request': {
      if (opts.dryRun) {
        return {
          detail: 'simulated API request',
          ...(step.save ? { queryName: step.save, value: '(dry-run)' } : {}),
        };
      }
      let url = step.url;
      if (!/^https?:\/\//i.test(url)) {
        if (!opts.baseUrl) {
          throw new Error(`The request URL "${step.url}" is relative and the test has no http(s) target URL to resolve it against.`);
        }
        url = new URL(url, opts.baseUrl).href;
      }
      const headers: Record<string, string> = { ...(step.headers ?? {}) };
      let body: string | undefined = step.body;
      if (step.json !== undefined) {
        body = JSON.stringify(step.json);
        if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) {
          headers['content-type'] = 'application/json';
        }
      }
      const timeoutMs = step.timeoutMs ?? 15_000;
      let res: Response;
      try {
        res = await fetch(url, {
          method: step.method,
          headers,
          body,
          redirect: 'follow',
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        throw new Error(`Request failed for ${step.method} ${url}: ${errorMessage(err)}`);
      }
      const text = await res.text();
      const statusOk =
        step.expectStatus === undefined
          ? res.status >= 200 && res.status < 300
          : Array.isArray(step.expectStatus)
            ? step.expectStatus.includes(res.status)
            : res.status === step.expectStatus;
      if (!statusOk) {
        const want = step.expectStatus === undefined ? '2xx' : Array.isArray(step.expectStatus) ? step.expectStatus.join('/') : String(step.expectStatus);
        throw new Error(
          `Unexpected response status for ${step.method} ${url}: expected ${want}, got ${res.status}${text ? ` — ${preview(text)}` : ''}`,
        );
      }
      if (step.expectBody !== undefined && !text.includes(step.expectBody)) {
        throw new Error(
          `Response body from ${step.method} ${url} does not contain "${step.expectBody}" — got: ${preview(text)}`,
        );
      }
      let parsed: unknown;
      let hasJson = false;
      try {
        parsed = JSON.parse(text);
        hasJson = true;
      } catch {
        parsed = undefined;
      }
      if (step.expectJson !== undefined) {
        if (!hasJson) {
          throw new Error(`Response from ${step.method} ${url} is not JSON — got: ${preview(text)}`);
        }
        if (!jsonSubset(parsed, step.expectJson)) {
          throw new Error(
            `Response JSON from ${step.method} ${url} does not match the expectation. Expected: ${preview(step.expectJson)} — got: ${preview(parsed)}`,
          );
        }
      }
      const value = hasJson ? parsed : text;
      return {
        detail: `HTTP ${res.status} ${step.method} ${url}${text ? ` · ${preview(value)}` : ''}`,
        ...(step.save ? { queryName: step.save, value } : {}),
      };
    }
    case 'mock': {
      if (opts.dryRun) return { detail: 'simulated network mock' };
      await required(driver, 'mock', 'mock', platform).call(driver, {
        url: step.url,
        ...(step.method !== undefined ? { method: step.method } : {}),
        ...(step.status !== undefined ? { status: step.status } : {}),
        ...(step.body !== undefined ? { body: step.body } : {}),
        ...(step.json !== undefined ? { json: step.json } : {}),
        ...(step.headers !== undefined ? { headers: step.headers } : {}),
        ...(step.delayMs !== undefined ? { delayMs: step.delayMs } : {}),
        ...(step.abort !== undefined ? { abort: step.abort } : {}),
      });
      return { detail: 'network mock installed' };
    }
    case 'unmock': {
      if (opts.dryRun) return { detail: 'simulated network mock removal' };
      await required(driver, 'unmock', 'unmock', platform).call(driver, step.url);
      return { detail: step.url ? 'network mock removed' : 'all network mocks removed' };
    }
    case 'network': {
      if (opts.dryRun) return { detail: 'simulated network conditions' };
      await required(driver, 'network', 'network', platform).call(driver, {
        ...(step.offline !== undefined ? { offline: step.offline } : {}),
        ...(step.latencyMs !== undefined ? { latencyMs: step.latencyMs } : {}),
        ...(step.downloadKbps !== undefined ? { downloadKbps: step.downloadKbps } : {}),
        ...(step.uploadKbps !== undefined ? { uploadKbps: step.uploadKbps } : {}),
      });
      const parts = networkParts(step);
      if (!step.preset && parts.length === 0) return { detail: 'network conditions reset' };
      return { detail: describeNetwork(step, step.preset) };
    }
    case 'i18n': {
      if (opts.dryRun) return { detail: 'simulated internationalization check' };
      if (platform === 'desktop') {
        throw new Error(
          'The "i18n" step is not supported on native desktop yet: the desktop driver only sees screenshots, not the screen text. Use i18n on web, Electron, Android, or iOS.',
        );
      }
      const locale = step.locale ?? opts.locale;
      if (i18nNeedsLocale(step) && !locale) {
        throw new Error('The "i18n" step needs a locale for date, number, or currency checks. Add locale to the test (or --locale), or set i18n: { locale: "de-DE" }.');
      }
      const issues = await required(driver, 'i18nAudit', 'i18n', platform).call(driver, {
        ...(locale ? { locale } : {}),
        ...(step.untranslated !== undefined ? { untranslated: step.untranslated } : {}),
        ...(step.date !== undefined ? { date: step.date } : {}),
        ...(step.dateStyle !== undefined ? { dateStyle: step.dateStyle } : {}),
        ...(step.number !== undefined ? { number: step.number } : {}),
        ...(step.currency !== undefined ? { currency: step.currency } : {}),
        ...(step.ignore !== undefined ? { ignore: step.ignore } : {}),
        ...(step.pseudo !== undefined ? { pseudo: step.pseudo } : {}),
        ...(step.direction !== undefined ? { direction: step.direction } : {}),
      });
      if (issues.length > 0) {
        throw new Error(`Internationalization check found ${issues.length} issue(s):\n${formatI18nIssues(issues)}`);
      }
      return { detail: `no i18n issues found${locale ? ` (${locale})` : ''}` };
    }
    case 'a11y': {
      if (opts.dryRun) return { detail: 'simulated accessibility audit' };
      const issues = await required(driver, 'a11yAudit', 'a11y', platform).call(driver, {
        rules: step.rules,
        ignore: step.ignore,
        wcag: step.wcag,
        exclude: step.exclude,
      });
      if (issues.length > 0) {
        throw new Error(
          `Accessibility check found ${issues.length} issue(s):\n${formatA11yIssues(issues)}`,
        );
      }
      return { detail: 'no accessibility issues found' };
    }
    case 'performance': {
      if (opts.dryRun) return { detail: 'simulated performance check' };
      if (platform !== 'web' && platform !== 'electron') {
        throw new Error('The "performance" step is only supported on "web" and "electron".');
      }
      const metrics = await required(driver, 'performance', 'performance', platform).call(driver);
      const detail = formatPerformance(metrics);
      const violations = performanceViolations(metrics, step);
      if (violations.length > 0) {
        throw new Error(`Performance check failed: ${violations.join('; ')} (${detail})`);
      }
      return { detail };
    }
  }
}

/** True when actual contains every expected field/value (recursive for objects and arrays). */
function jsonSubset(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    return expected.every((value, i) => jsonSubset(actual[i], value));
  }
  if (expected && typeof expected === 'object') {
    if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false;
    const a = actual as Record<string, unknown>;
    return Object.entries(expected as Record<string, unknown>).every(
      ([key, value]) => Object.prototype.hasOwnProperty.call(a, key) && jsonSubset(a[key], value),
    );
  }
  return Object.is(actual, expected);
}

export function newRunId(date = new Date()): string {
  return `${date.toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
}

interface PlannedStep {
  step: Step;
  hook?: 'before' | 'after';
}

export function lastFailureFile(cwd = process.cwd()): string {
  return path.join(cwd, '.ruvi', 'last-failure.json');
}

/** Resolve defaults once for both execution and comparisons with saved runs. */
export function runSettings(spec: TestSpec, opts: RunOptions): Pick<RunResult, 'browser' | 'viewport' | 'profile' | 'locale' | 'timezone'> {
  const web = spec.platform === 'web' || spec.platform === 'electron';
  return {
    browser: web ? opts.browser ?? spec.browser ?? 'chromium' : undefined,
    viewport: web ? opts.viewport ?? spec.target.viewport ?? { width: 1280, height: 800 } : undefined,
    profile: opts.profile,
    locale: ['web', 'electron', 'android', 'ios'].includes(spec.platform) ? opts.locale ?? spec.locale : undefined,
    timezone: spec.platform === 'web' ? opts.timezone ?? spec.timezone : undefined,
  };
}

/** Fingerprint of the effective run settings, so verify can reject a rewritten test. */
export function specFingerprint(
  spec: TestSpec,
  browser?: BrowserName,
  viewport?: ViewportConfig,
  profile?: string,
  locale?: string,
  timezone?: string,
): string {
  const payload = {
    file: spec.file,
    name: spec.name,
    platform: spec.platform,
    engine: spec.engine ?? null,
    target: spec.target,
    browser: browser ?? null,
    viewport: viewport ?? null,
    profile: profile ?? null,
    // Preserve hashes of tests recorded before locale support.
    ...(locale ? { locale } : {}),
    ...(timezone ? { timezone } : {}),
    timeoutMs: spec.timeoutMs ?? 15000,
    tags: spec.tags ?? [],
    vars: spec.vars ?? {},
    caseLabel: spec.caseLabel ?? null,
    before: spec.before ?? [],
    steps: spec.steps,
    after: spec.after ?? [],
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function recordLastFailure(cwd: string, result: RunResult, opts: RunOptions): void {
  const failedStep = result.steps.find((s) => s.status === 'failed');
  const record = {
    runId: result.id,
    file: result.file,
    name: result.name,
    failedAt: result.endedAt,
    step: failedStep?.title,
    stepIndex: failedStep?.index,
    error: failedStep?.error ?? result.error,
    runFile: path.join('runs', result.id, 'result.json').split(path.sep).join('/'),
    ...(result.specHash ? { specHash: result.specHash } : {}),
    ...(result.browser ? { browser: result.browser } : {}),
    ...(result.viewport ? { viewport: result.viewport } : {}),
    ...(result.profile ? { profile: result.profile } : {}),
    ...(result.caseLabel ? { caseLabel: result.caseLabel } : {}),
    ...(result.locale ? { locale: result.locale } : {}),
    ...(result.timezone ? { timezone: result.timezone } : {}),
    ...(opts.locale && result.locale ? { localeOverride: true } : {}),
    ...(opts.timezone && result.timezone ? { timezoneOverride: true } : {}),
  };
  const file = lastFailureFile(cwd);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(record, null, 2));
}

/** Run the same expanded, profiled cases for the dashboard and MCP. */
export async function runTestFile(file: string, opts: RunOptions): Promise<{ spec: TestSpec; runs: RunResult[] }> {
  const active = activateProfile(opts.cwd, opts.profile);
  try {
    const spec = loadSpec(file, undefined, opts.cwd);
    const runs: RunResult[] = [];
    for (const row of expandSpecCases(spec)) {
      runs.push(await runSpec(applyProfile(row, active.profile), { ...opts, profile: active.name }));
    }
    return { spec, runs };
  } finally {
    active.restore();
  }
}

export async function runSpec(spec: TestSpec, opts: RunOptions = {}): Promise<RunResult> {
  if (spec.engine === 'maestro') return runMaestro(spec, opts);
  const session = createAiUsageSession();
  return await runWithAiUsage(session, () => runSpecTracked(spec, opts, session));
}

async function runSpecTracked(spec: TestSpec, opts: RunOptions, aiSession: UsageCollector): Promise<RunResult> {
  const cwd = opts.cwd ?? process.cwd();
  const dryRun = !!opts.dryRun;
  const startedAt = new Date();
  const runId = newRunId(startedAt);
  const runDir = path.resolve(cwd, opts.artifactsRoot ?? 'runs', runId);
  const artifactsDir = path.join(runDir, 'artifacts');
  fs.mkdirSync(artifactsDir, { recursive: true });

  const logs: string[] = [];
  const emitLog = (line: string) => {
    logs.push(line);
    if (logs.length > 200) logs.shift();
    opts.onLog?.(line);
  };
  const { browser, viewport, locale, timezone } = runSettings(spec, opts);
  const target = opts.viewport ? { ...spec.target, viewport: opts.viewport } : spec.target;
  const ctx: DriverContext = {
    runDir,
    artifactsDir,
    timeoutMs: spec.timeoutMs ?? 15_000,
    headed: !!opts.headed,
    video: !!opts.video,
    browser,
    ...(locale ? { locale } : {}),
    ...(timezone ? { timezoneId: timezone } : {}),
    trace: !!opts.trace,
    onLog: emitLog,
  };

  const planned: PlannedStep[] = [];
  for (const step of spec.before ?? []) planned.push({ step, hook: 'before' });
  for (const step of spec.steps) planned.push({ step });
  for (const step of spec.after ?? []) planned.push({ step, hook: 'after' });

  // Copy each step: redaction must never rewrite the spec used by a retry.
  const steps: StepResult[] = planned.map((p, i) => ({
    index: i + 1,
    step: structuredClone(p.step),
    title: p.hook ? `[${p.hook}] ${describeStep(p.step)}` : describeStep(p.step),
    ...(p.hook ? { hook: p.hook } : {}),
    status: 'skipped' as const,
    ms: 0,
  }));

  const result: RunResult = {
    id: runId,
    name: spec.name,
    platform: spec.platform,
    file: path.relative(cwd, spec.file) || spec.file,
    status: 'failed',
    dryRun,
    startedAt: startedAt.toISOString(),
    endedAt: startedAt.toISOString(),
    durationMs: 0,
    steps,
    artifactsDir,
  };
  if (browser) result.browser = browser;
  if (viewport) result.viewport = viewport;
  if (locale) result.locale = locale;
  if (timezone) result.timezone = timezone;
  if (spec.tags && spec.tags.length > 0) result.tags = [...spec.tags];
  if (spec.caseLabel) result.caseLabel = spec.caseLabel;
  if (opts.profile) result.profile = opts.profile;
  result.specHash = specFingerprint(spec, browser, result.viewport, opts.profile, locale, timezone);

  // Replay cache: off by default. --cache or "cache: true" replays saved query results
  // when the test fingerprint and the step match. Dry runs never use or fill it.
  const cacheWanted = opts.cache === false ? false : opts.cache === true || spec.cache === true;
  const cache: CacheState = { data: {}, useCache: false, dirty: false, scope: result.specHash };
  const hasSecrets = !!spec.secrets?.length || planned.some(({ step }) => hasSecret(step));
  if (cacheWanted && !dryRun && !hasSecrets) {
    if (!opts.refreshCache) cache.data = loadCache(cacheFile(spec.file, cwd, cache.scope));
    cache.useCache = true;
    emitLog(opts.refreshCache
      ? 'Retrying with fresh queries. A passing run will update the cache.'
      : 'Replay cache is on: saved queries replay without a model call. Actions and assertions still run.');
  } else if (cacheWanted && !dryRun) {
    emitLog('Replay disabled because this test uses secrets.');
  } else if (cacheWanted && dryRun) {
    emitLog('Note: a dry run never uses or fills the replay cache.');
  }
  const redactor = new Redactor();
  for (const s of spec.secrets ?? []) redactor.add(s);
  for (const s of [...(spec.before ?? []), ...spec.steps, ...(spec.after ?? [])]) {
    if (hasSecret(s) && 'value' in s && typeof s.value === 'string') redactor.add(s.value);
  }

  const driver = createDriver(spec.platform, { dryRun });
  const vars: Record<string, string> = {};
  const baseUrl = /^https?:\/\//i.test(target.url ?? '') ? target.url : undefined;
  let failed = false;

  try {
    await driver.init(target, spec.dir, ctx);

    for (let i = 0; i < planned.length; i++) {
      const plan = planned[i];
      const sr = steps[i];
      // On a failure, skip the rest of before/main steps but always run after hooks.
      if (plan.hook !== 'after' && failed) continue;
      const t0 = Date.now();
      try {
        const visual: VisualContext = {
          spec,
          cwd,
          runDir,
          stepIndex: sr.index,
          dryRun,
          updateBaselines: !!opts.updateBaselines,
          requireBaselines: !!opts.requireBaselines,
        };
        const outcome = await executeStep(driver, plan.step, cache, spec.platform, {
          heal: opts.heal,
          visual,
          vars,
          dryRun,
          redactor,
          runStartedAt: startedAt.getTime(),
          baseUrl,
          visualNote:
            opts.visualNote !== true
              ? undefined
              : describeVisualChange,
          ...(locale ? { locale } : {}),
        });
        // Captured values marked secret (query / email / sms) are hidden from now on.
        if (hasSecret(plan.step) && outcome.value !== undefined) {
          redactor.add(varText(outcome.value));
        }
        let detail = outcome.detail;
        if (outcome.healed) {
          const note = `healed selector: ${outcome.healed.from} → ${outcome.healed.to}`;
          detail = detail ? `${detail} · ${note}` : note;
        }
        sr.detail = dryRun
          ? `simulated${detail ? ` (${detail})` : ''}`
          : detail;
        sr.cached = outcome.cached;
        if (outcome.healed) sr.healed = outcome.healed;
        if (outcome.queryName) {
          result.queries = result.queries ?? {};
          result.queries[outcome.queryName] = outcome.value;
          vars[outcome.queryName] = varText(outcome.value);
        }
        sr.status = 'passed';
      } catch (err) {
        failed = true;
        sr.status = 'failed';
        sr.error = stepError(err);
        const diffRel = (err as { diffPath?: string }).diffPath;
        if (diffRel) sr.diff = diffRel;
        // Model text is commentary. It must not affect error classification or verification.
        const note = (err as { visualNote?: string }).visualNote;
        if (note) sr.detail = 'What changed: ' + note;
        const actualRel = (err as { actualPath?: string }).actualPath;
        if (actualRel) sr.actual = actualRel;
        if (!dryRun && typeof driver.pageState === 'function') {
          try {
            const state = await driver.pageState();
            if (state) {
              sr.pageUrl = state.url;
              sr.pageText = state.text;
            }
          } catch {
            // page context is best-effort
          }
        }
        try {
          const shot = await driver.screenshot();
          if (shot && shot.length > 0) {
            const rel = `artifacts/step-${String(sr.index).padStart(2, '0')}.png`;
            fs.writeFileSync(path.join(runDir, rel), shot);
            sr.screenshot = rel;
          }
        } catch {
          // A screenshot is best-effort.
        }
      } finally {
        sr.ms = Date.now() - t0;
        redactStep(sr, redactor);
        opts.onStep?.(sr);
      }
    }
  } catch (err) {
    failed = true;
    result.error = stepError(err);
  } finally {
    try {
      await driver.close();
    } catch {
      // ignore cleanup errors
    }
  }

  const videoFile = path.join(artifactsDir, 'video.webm');
  try {
    if (fs.existsSync(videoFile) && fs.statSync(videoFile).size > 0) {
      result.video = 'artifacts/video.webm';
    }
  } catch {
    // video is optional
  }
  const traceFile = path.join(artifactsDir, 'trace.zip');
  try {
    if (fs.existsSync(traceFile) && fs.statSync(traceFile).size > 0) {
      result.trace = 'artifacts/trace.zip';
    }
  } catch {
    // trace is optional
  }

  const endedAt = new Date();
  result.status = failed ? 'failed' : 'passed';
  result.endedAt = endedAt.toISOString();
  result.durationMs = endedAt.getTime() - startedAt.getTime();
  if (failed && logs.length > 0) result.logs = [...logs];
  // A late capture may also occur in earlier or skipped steps.
  if (redactor.active) {
    for (const sr of result.steps) redactStep(sr, redactor);
    result.name = redactor.text(result.name);
    result.file = redactor.text(result.file);
    if (result.error) result.error = redactor.text(result.error);
    if (result.logs) result.logs = result.logs.map((line) => redactor.text(line));
    if (result.queries) redactor.apply(result.queries);
  }

  if (failed) {
    try {
      result.diagnosis = await diagnoseRun(result, { cwd, useAi: !!opts.diagnose });
    } catch {
      // diagnosis must not hide the test result
    }
  }
  const usage = summarizeAiUsage(aiSession);
  if (usage.calls > 0) result.aiUsage = usage;

  if (!failed && cache.dirty && cache.useCache) {
    try {
      saveCache(cacheFile(spec.file, cwd, cache.scope), pruneCache(cache.data, cache.scope ?? ''));
    } catch {
      // a cache write error must not fail a run
    }
  }

  fs.writeFileSync(path.join(runDir, 'result.json'), JSON.stringify(result, null, 2));
  fs.writeFileSync(path.join(runDir, 'report.html'), renderReportHtml(result));
  fs.writeFileSync(path.join(runDir, 'report.md'), renderRunMarkdown(result));
  try {
    recordHistory(cwd, result);
  } catch {
    // history is best-effort
  }
  if (failed && !dryRun && opts.recordFailure !== false) {
    try {
      recordLastFailure(cwd, result, opts);
    } catch {
      // last-failure tracking is best-effort
    }
  }
  try {
    if (!dryRun) {
      for (const s of result.steps) {
        if (s.healed) {
          addMemory('heal', `${result.name} (${result.file}): selector ${s.healed.from} → ${s.healed.to}${s.healed.reason ? ` (${s.healed.reason})` : ''}`, cwd);
        }
      }
      if (result.status === 'failed') {
        const bad = result.steps.find((s) => s.status === 'failed');
        addMemory('run', `Test "${result.name}" (${result.file}) failed at step "${bad?.title ?? 'unknown'}"${bad?.error ? `: ${bad.error.split('\n')[0].slice(0, 160)}` : ''}`, cwd);
      } else {
        // A pass after a saved failure is a fix worth remembering.
        try {
          const saved = fs.readFileSync(lastFailureFile(cwd), 'utf8');
          const lf = JSON.parse(saved) as Partial<RunResult> & { runId?: string; step?: string };
          // Multiple browsers, profiles and data rows can all share the same file.
          const sameRun = lf.specHash ? lf.specHash === result.specHash :
            lf.caseLabel === result.caseLabel && lf.profile === result.profile &&
            (!lf.browser || lf.browser === result.browser) &&
            (!lf.viewport || (lf.viewport.width === result.viewport?.width && lf.viewport.height === result.viewport?.height));
          if (lf.file === result.file && sameRun) {
            const fixedRunId = lf.runId || crypto.createHash('sha256').update(saved).digest('hex');
            addMemory('fix', `Test "${result.name}" (${result.file}) now passes${lf.step ? ` (was failing at "${lf.step}")` : ''}.`, cwd, fixedRunId);
          }
        } catch {
          // no saved failure for this project
        }
      }
    }
  } catch {
    // memory is best-effort
  }

  return result;
}
