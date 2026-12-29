import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { stringify } from 'yaml';
import { checkoutMatchesTree, gitDiffBetween, resolveGitTree, selectAffectedTests } from './affected.js';
import { errorText } from './ai.js';
import { isSafeRunId } from './cluster.js';
import { firstErrorLine, isInfrastructureError } from './errors.js';
import { findExploreResults, type BugReport, type ExploreCase, type ExploreResult } from './explore.js';
import { activateProfile, applyProfile } from './profiles.js';
import { isInside } from './security.js';
import { defaultTestsDir, expandSpecCases, loadSpec, parseSpec, slugify, stepToYaml } from './spec.js';
import { lastFailureFile, runSettings, runSpec, specFingerprint } from './runner.js';
import type { BrowserName, RunResult, Step, TargetConfig, TestSpec, ViewportConfig } from './types.js';

export interface RegressionRecord {
  bugId: string;
  title: string;
  exploreId: string;
  testFile: string;
  createdAt: string;
  verified?: boolean;
  verifiedAt?: string;
  verifiedRunId?: string;
  lastRun?: { runId: string; status: 'passed' | 'failed'; at: string };
  reproduction?: {
    runId: string;
    status: 'reproduced' | 'not-reproduced';
    at: string;
    specHash?: string;
    /** Promotion moves the test, but the failing run fingerprint includes its original filename. */
    specFile?: string;
  };
  reproductionReason?: string;
  /** Content hash of the generated bug case. Used to detect assertion edits before verification. */
  caseHash?: string;
  /** SHA-256 of the generated test text. Used to detect that a file belongs to another record. */
  testHash?: string;
  /** Previous destination preserved because its ownership was ambiguous. */
  displacedFile?: string;
}

interface ReproLink {
  bugId: string;
  exploreId: string;
  specFile: string;
  createdAt: string;
  reproduced?: boolean;
  reproductionReason?: string;
  lastRunId?: string;
  /** Effective test and settings of the confirmed failure, including its profile. */
  specHash?: string;
  updatedAt?: string;
  /** Content hash of the generated bug case. Used to detect edits before verification. */
  caseHash?: string;
}

export interface WorkflowRunOptions {
  headed?: boolean;
  trace?: boolean;
  browser?: BrowserName;
  viewport?: ViewportConfig;
  diagnose?: boolean;
  profile?: string;
  /** Explore id for bug lookup (defaults to the newest explore with the bug). */
  exploreId?: string;
  /* Used by createRegression; default true. */
  run?: boolean;
  /* Used by createRegression; overwrite an existing regression file. */
  force?: boolean;
  /* Test folder for verify --before/--after. */
  inputs?: string[];
  dryRun?: boolean;
}

export interface RegressionCreateResult {
  record: RegressionRecord;
  file: string;
  created: boolean;
  run?: RunResult;
  reproduced?: boolean;
  reproductionReason?: string;
}

export interface ReproduceResult {
  bugId: string;
  bugTitle: string;
  exploreId: string;
  file: string;
  reproduced: boolean;
  reproductionReason?: string;
  run: RunResult;
}

export interface VerifyResult {
  mode: 'last-failure' | 'diff';
  passed: boolean;
  summary: string;
  regression?: string;
  bugId?: string;
  run?: RunResult;
  runs?: RunResult[];
  previous?: { runId: string; file?: string; error?: string };
  affected?: string[];
  invalid?: Array<{ file: string; error: string }>;
}

function normRel(cwd: string, file: string): string {
  const abs = path.isAbsolute(file) ? file : path.resolve(cwd, file);
  return path.relative(path.resolve(cwd), abs).split(path.sep).join('/');
}

export function regressionsDir(cwd = process.cwd()): string {
  return path.join(cwd, '.ruvi', 'regressions');
}

export function reproDir(cwd = process.cwd()): string {
  return path.join(cwd, '.ruvi', 'repro');
}

function safeBugId(bugId: string): string {
  const clean = bugId.trim();
  if (clean === '.' || clean === '..' || !/^[A-Za-z0-9._-]+$/.test(clean)) {
    throw new Error(`Invalid bug id "${bugId}". Use a name like BUG-12.`);
  }
  return clean;
}

function safeExploreId(exploreId: string): string {
  const clean = exploreId.trim();
  if (clean === '.' || clean === '..' || !/^[A-Za-z0-9._-]+$/.test(clean)) {
    throw new Error(`Invalid explore id "${exploreId}". Use an id from ./explores.`);
  }
  return clean;
}

export function loadRegression(cwd: string, bugId: string, exploreId?: string): RegressionRecord | undefined {
  const wantedBug = safeBugId(bugId);
  if (exploreId !== undefined) {
    return listRegressions(cwd).find((r) => r.bugId === wantedBug && r.exploreId === exploreId);
  }
  try {
    const base = path.join(regressionsDir(cwd), `${wantedBug}.json`);
    if (fs.existsSync(base)) {
      const data = JSON.parse(fs.readFileSync(base, 'utf8')) as RegressionRecord;
      if (data && data.bugId === wantedBug) return data;
    }
  } catch {
    // fall through to a scan
  }
  return listRegressions(cwd).find((r) => r.bugId === wantedBug);
}

export function listRegressions(cwd = process.cwd()): RegressionRecord[] {
  const dir = regressionsDir(cwd);
  if (!fs.existsSync(dir)) return [];
  const out: RegressionRecord[] = [];
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith('.json')) continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, entry), 'utf8')) as RegressionRecord;
      if (data && typeof data.bugId === 'string' && typeof data.testFile === 'string') out.push(data);
    } catch {
      // skip broken records
    }
  }
  return out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function regressionRecordFile(cwd: string, record: RegressionRecord): string {
  const dir = regressionsDir(cwd);
  if (fs.existsSync(dir)) {
    for (const entry of fs.readdirSync(dir)) {
      if (!entry.endsWith('.json')) continue;
      try {
        const data = JSON.parse(fs.readFileSync(path.join(dir, entry), 'utf8')) as RegressionRecord;
        if (data && data.bugId === record.bugId && data.exploreId === record.exploreId) {
          return path.join(dir, entry);
        }
      } catch {
        // skip broken records
      }
    }
  }
  const base = path.join(dir, `${safeBugId(record.bugId)}.json`);
  if (!fs.existsSync(base)) return base;
  const exp = record.exploreId ? safeExploreId(record.exploreId) : 'explore';
  let candidate = path.join(dir, `${safeBugId(record.bugId)}--${exp}.json`);
  for (let n = 2; fs.existsSync(candidate); n++) {
    candidate = path.join(dir, `${safeBugId(record.bugId)}--${exp}-${n}.json`);
  }
  return candidate;
}

function saveRegression(cwd: string, record: RegressionRecord): void {
  const dir = regressionsDir(cwd);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(regressionRecordFile(cwd, record), JSON.stringify(record, null, 2));
}

function listReproLinks(cwd: string): ReproLink[] {
  const dir = reproDir(cwd);
  if (!fs.existsSync(dir)) return [];
  const out: ReproLink[] = [];
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith('.json')) continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, entry), 'utf8')) as ReproLink;
      if (data && typeof data.bugId === 'string' && typeof data.specFile === 'string') out.push(data);
    } catch {
      // skip broken links
    }
  }
  return out;
}

function resolveExploreTarget(platform: string, target: TargetConfig, cwd: string): TargetConfig {
  const out: TargetConfig = { ...target };
  if (platform === 'web' && out.url && !/^[a-z][a-z0-9+.-]*:/i.test(out.url)) {
    out.url = path.resolve(cwd, out.url);
  } else if (platform === 'electron' && out.executable && !path.isAbsolute(out.executable)) {
    out.executable = path.resolve(cwd, out.executable);
  } else if (platform === 'desktop' && out.appPath && !path.isAbsolute(out.appPath)) {
    out.appPath = path.resolve(cwd, out.appPath);
  }
  return out;
}

interface BugContext {
  explore: ExploreResult;
  bug: BugReport;
  case?: ExploreCase;
  steps: Step[];
}

export function findBug(cwd: string, bugIdInput: string, exploreId?: string): BugContext {
  const bugId = safeBugId(bugIdInput).toUpperCase();
  let explores: ExploreResult[];
  if (exploreId !== undefined && exploreId !== '') {
    const id = safeExploreId(exploreId);
    const found = findExploreResults(cwd).find((e) => e.id === id);
    if (!found) throw new Error(`Explore not found: ${exploreId}. Look in ./explores.`);
    explores = [found];
  } else {
    explores = findExploreResults(cwd).sort((a, b) => String(b.endedAt).localeCompare(String(a.endedAt)));
  }
  for (const explore of explores) {
    const bug = explore.bugs.find((b) => b.id.toUpperCase() === bugId);
    if (!bug) continue;
    const foundCase =
      explore.cases.find((c) => c.bugId?.toUpperCase() === bugId) ??
      explore.cases.find((c) => c.title === bug.caseTitle);
    const steps = foundCase ? foundCase.steps.map((s) => s.step) : [];
    if (steps.length === 0) {
      throw new Error(
        `Bug ${bugId} in explore ${explore.id} has no saved case steps to reproduce. Run a new explore without --dry-run.`,
      );
    }
    return { explore, bug, case: foundCase, steps };
  }
  throw new Error(
    `Bug ${bugId} was not found in saved explore results in ./explores. Run "ruvi explore" first or pass --explore <id>.`,
  );
}

function regressionDoc(ctx: BugContext, cwd: string): { doc: Record<string, unknown>; steps: Step[] } {
  const target = resolveExploreTarget(ctx.explore.platform, ctx.explore.target, cwd);
  const tags = ['regression', ctx.bug.id.toLowerCase()];
  return {
    doc: {
      name: `Regression ${ctx.bug.id}: ${ctx.bug.title}`,
      platform: ctx.explore.platform,
      tags,
      target,
      steps: ctx.steps.map(stepToYaml),
    },
    steps: ctx.steps,
  };
}

function regressionTestFile(cwd: string, ctx: BugContext): string {
  const name = `regression-${slugify(`${ctx.bug.id} ${ctx.bug.title}`)}.yaml`;
  return path.join(cwd, 'tests', name);
}

function textHash(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function fileHash(file: string): string | undefined {
  try {
    // Git may have checked the generated YAML out with Windows line endings.
    return textHash(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
  } catch {
    return undefined;
  }
}

function generatedTestHash(cwd: string, record: RegressionRecord): string | undefined {
  if (record.testHash) return record.testHash;
  // Legacy records can still be identified from the saved Explore case.
  try {
    const ctx = findBug(cwd, record.bugId, record.exploreId);
    return textHash(stringify(regressionDoc(ctx, cwd).doc, { lineWidth: 0 }));
  } catch {
    return undefined;
  }
}

function matchesGeneratedTest(cwd: string, record: RegressionRecord): boolean {
  const expected = generatedTestHash(cwd, record);
  return !!expected && fileHash(path.resolve(cwd, record.testFile)) === expected;
}

/** Check for a move before adopting or replacing a file at an otherwise unclaimed path. */
function possibleMovedTest(
  cwd: string,
  hash: string,
  current: RegressionRecord | undefined,
  others: RegressionRecord[],
): boolean {
  const ownHash = current && generatedTestHash(cwd, current);
  const unchanged = hash === ownHash;
  // We already protected the ambiguous file and saved this unchanged replacement separately.
  if (unchanged && current?.displacedFile && fs.existsSync(path.resolve(cwd, current.displacedFile))) return false;
  for (const other of others) {
    // Two sessions can legitimately generate identical tests at distinct paths.
    const otherFile = path.resolve(cwd, other.testFile);
    const present = fs.existsSync(otherFile);
    if (unchanged && present) continue;
    const otherHash = generatedTestHash(cwd, other);
    if (!otherHash || otherHash === hash) return true;
    // If both files changed, neither original hash can rule out an edited swap.
    // Only replace an edit in place when the other test is still accounted for.
    if (!unchanged && (!present || fileHash(otherFile) !== otherHash)) return true;
  }
  return false;
}

/** Choose a regression file name that does not overwrite an existing or claimed file. */
function nextRegressionTestFile(cwd: string, ctx: BugContext, exclude = new Set<string>()): string {
  const base = regressionTestFile(cwd, ctx);
  if (!fs.existsSync(base) && !exclude.has(normRel(cwd, base))) return base;
  const stem = base.replace(/\.yaml$/i, '');
  for (let n = 2; n < 10000; n++) {
    const candidate = `${stem}-${n}.yaml`;
    if (!fs.existsSync(candidate) && !exclude.has(normRel(cwd, candidate))) return candidate;
  }
  throw new Error(`Cannot find a free regression test file name for ${ctx.bug.id} in tests/.`);
}

/** Stable hash of the test behavior: platform, target, vars and steps. */
function regressionContentHash(spec: TestSpec): string {
  return textHash(
    JSON.stringify({
      platform: spec.platform,
      target: spec.target,
      vars: spec.vars ?? {},
      before: spec.before ?? [],
      steps: spec.steps,
      after: spec.after ?? [],
    }),
  );
}

/** Content hash of the canonical regression test generated from the saved explore case. */
function canonicalCaseHash(cwd: string, ctx: BugContext): string {
  const { doc } = regressionDoc(ctx, cwd);
  const spec = parseSpec(stringify(doc, { lineWidth: 0 }), path.join(cwd, '.ruvi', 'regression-case.yaml'));
  return regressionContentHash(expandSpecCases(spec)[0] ?? spec);
}

/** Match failure causes across reporter versions without comparing volatile response bodies or timeouts. */
function failureCause(step: Step, error?: string): string {
  const line = firstErrorLine(error);
  if (step.kind === 'request') {
    const status = /^Unexpected response status .*?, got (\d+)/.exec(line);
    if (status) return `status ${status[1]}`;
    if (/^(Response JSON .* does not match|JSON response did not match)/i.test(line)) return 'json mismatch';
  }
  if (step.kind === 'expectText' || step.kind === 'expectNotText') {
    if (/^locator\.waitFor: Timeout \d+ms exceeded/i.test(line)) return 'text visibility';
    if (step.kind === 'expectText' && /^Expected text .* was not found/.test(line)) return 'text visibility';
    if (step.kind === 'expectNotText' && /^(Text .* is still visible|Unexpected text:)/.test(line)) return 'text visibility';
  }
  return line.replace(/Timeout \d+ms exceeded/, 'Timeout exceeded');
}

/** True when a failed run is a real product failure, not an unavailable app or wrong step. */
function assessReproduction(ctx: BugContext, run: RunResult): { reproduced: boolean; reason?: string } {
  if (run.dryRun) return { reproduced: false, reason: 'a dry run cannot reproduce the bug' };
  if (run.status !== 'failed') return { reproduced: false };
  const failed = run.steps.find((s) => s.status === 'failed');
  const errors = [run.error, ...run.steps.filter((s) => s.status === 'failed').map((s) => s.error)]
    .filter(Boolean)
    .join('\n');
  if (isInfrastructureError(errors) || run.diagnosis?.cause === 'environment') {
    return { reproduced: false, reason: 'the application or environment was unavailable, so the bug was not reproduced' };
  }
  if (!failed) {
    return { reproduced: false, reason: 'the test did not reach the failing step' };
  }
  const steps = ctx.case?.steps ?? [];
  const index = steps.findIndex((s) => s.status === 'failed');
  const original = steps[index];
  if (original && (run.steps.indexOf(failed) !== index || (original.title && failed.title !== original.title))) {
    return { reproduced: false, reason: `the test failed at a different step (${failed.title}) than the original bug` };
  }
  if (original?.error && failureCause(original.step, original.error) !== failureCause(original.step, failed.error)) {
    return { reproduced: false, reason: `the failure at ${failed.title} had a different cause than the original bug` };
  }
  return { reproduced: true };
}

function reproStem(cwd: string, bugId: string, exploreId: string): string {
  const dir = reproDir(cwd);
  const base = safeBugId(bugId);
  const baseLink = path.join(dir, `${base}.json`);
  const matches = (file: string) => {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8')) as ReproLink;
      return data.exploreId === exploreId;
    } catch {
      return false;
    }
  };
  if (!fs.existsSync(baseLink) || matches(baseLink)) return base;
  const exp = safeExploreId(exploreId);
  let stem = `${base}--${exp}`;
  for (let n = 2; fs.existsSync(path.join(dir, `${stem}.json`)) && !matches(path.join(dir, `${stem}.json`)); n++) {
    stem = `${base}--${exp}-${n}`;
  }
  return stem;
}

/** Turn an explore bug into a saved regression test and (by default) verify that it fails. */
export async function createRegression(
  cwd: string,
  bugIdInput: string,
  opts: WorkflowRunOptions = {},
): Promise<RegressionCreateResult> {
  const bugId = safeBugId(bugIdInput.trim().toUpperCase());
  const ctx = findBug(cwd, bugId, opts.exploreId);
  return await createRegressionFromContext(cwd, ctx, opts);
}

/** Compare the effective run at the file path used when this record was first reproduced. */
function matchesReproduction(
  cwd: string,
  record: RegressionRecord,
  spec: TestSpec,
  settings: Pick<RunResult, 'browser' | 'viewport' | 'profile' | 'locale' | 'timezone'>,
): boolean {
  const proof = record.reproduction;
  if (!proof) return false;
  const expected = proof.specHash ?? savedRun(cwd, proof.runId)?.specHash;
  const file = path.resolve(cwd, proof.specFile ?? record.testFile);
  return !!expected && expected === specFingerprint({ ...spec, file }, settings.browser, settings.viewport, settings.profile, settings.locale, settings.timezone);
}

export async function createRegressionFromContext(
  cwd: string,
  ctx: BugContext,
  opts: WorkflowRunOptions = {},
): Promise<RegressionCreateResult> {
  const records = listRegressions(cwd);
  const existing = records.find((r) => r.bugId === ctx.bug.id && r.exploreId === ctx.explore.id);
  const file = existing ? path.resolve(cwd, existing.testFile) : regressionTestFile(cwd, ctx);
  const present = fs.existsSync(file);
  if (existing && present && !opts.force) {
    const active = activateProfile(cwd, opts.profile);
    try {
      let reason = existing.reproductionReason;
      if (!matchesGeneratedTest(cwd, existing)) {
        reason = 'the saved test has changed since it was generated';
      } else if (existing.reproduction) {
        const spec = applyProfile(loadSpec(file, undefined, cwd), active.profile);
        const settings = runSettings(spec, { ...opts, profile: active.name });
        if (!matchesReproduction(cwd, existing, spec, settings)) {
          reason = 'the saved result belongs to different test settings';
        }
      }
      return {
        record: existing,
        file: existing.testFile,
        created: false,
        reproduced: existing.reproduction ? !reason && existing.reproduction.status === 'reproduced' : undefined,
        reproductionReason: reason,
      };
    } finally {
      active.restore();
    }
  }

  const { doc } = regressionDoc(ctx, cwd);
  const text = stringify(doc, { lineWidth: 0 });
  const testHash = textHash(text);
  const others = records.filter((r) => r !== existing);
  const claimed = new Set(others.map((r) => normRel(cwd, r.testFile)));
  const hash = present ? fileHash(file) : undefined;
  // Never replace an untracked manual file. Only --force reaches an existing record here.
  const conflict =
    claimed.has(normRel(cwd, file)) ||
    (present && (!hash || (!existing && hash !== testHash) || possibleMovedTest(cwd, hash, existing, others)));
  const fileAbs = conflict ? nextRegressionTestFile(cwd, ctx, claimed) : file;

  // Validate the profile before creating a runnable file or replacing an edited test.
  const active = activateProfile(cwd, opts.profile);
  try {
    let spec: TestSpec;
    try {
      spec = parseSpec(text, fileAbs);
    } catch (err) {
      throw new Error(`The explore case for ${ctx.bug.id} cannot be saved as a regression test: ${errorText(err)}`);
    }
    const record: RegressionRecord = {
      bugId: ctx.bug.id,
      title: ctx.bug.title,
      exploreId: ctx.explore.id,
      testFile: normRel(cwd, fileAbs),
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      caseHash: regressionContentHash(expandSpecCases(spec)[0] ?? spec),
      testHash,
      displacedFile: existing && conflict ? existing.testFile : existing?.displacedFile,
    };
    const prepared = opts.run === false ? undefined : applyProfile(spec, active.profile);
    if (!opts.dryRun && (conflict || hash !== testHash)) {
      fs.mkdirSync(path.dirname(fileAbs), { recursive: true });
      fs.writeFileSync(fileAbs, text, { flag: !conflict && present ? 'w' : 'wx' });
    }
    let run: RunResult | undefined;
    let reproduced: boolean | undefined;
    let reproductionReason: string | undefined;
    if (prepared) {
      run = await runSpec(prepared, {
        cwd,
        headed: opts.headed,
        trace: opts.trace,
        browser: opts.browser,
        viewport: opts.viewport,
        diagnose: opts.diagnose,
        profile: active.name,
        dryRun: opts.dryRun,
        // Regression checks never replay AI steps from the cache.
        cache: false,
      });
      if (!opts.dryRun) {
        const assessed = assessReproduction(ctx, run);
        reproduced = assessed.reproduced;
        reproductionReason = assessed.reason;
        record.reproduction = {
          runId: run.id,
          status: reproduced ? 'reproduced' : 'not-reproduced',
          at: run.endedAt,
          specHash: run.specHash,
        };
        if (reproductionReason) record.reproductionReason = reproductionReason;
        record.lastRun = { runId: run.id, status: run.status === 'passed' ? 'passed' : 'failed', at: run.endedAt };
        record.verified = false;
      } else {
        reproduced = false;
        reproductionReason = 'a dry run cannot reproduce the bug';
      }
    }
    if (!opts.dryRun) saveRegression(cwd, record);
    return {
      record,
      file: record.testFile,
      created: true,
      run,
      reproduced,
      ...(reproductionReason ? { reproductionReason } : {}),
    };
  } finally {
    active.restore();
  }
}

/** Reproduce an explore bug by running its case again from a temporary spec file. */
export async function reproduceBug(
  cwd: string,
  bugIdInput: string,
  opts: WorkflowRunOptions = {},
): Promise<ReproduceResult> {
  const bugId = safeBugId(bugIdInput.trim().toUpperCase());
  const ctx = findBug(cwd, bugId, opts.exploreId);
  const { doc } = regressionDoc(ctx, cwd);
  const stem = reproStem(cwd, bugId, ctx.explore.id);
  const fileAbs = path.join(reproDir(cwd), `${stem}.yaml`);
  const linkFile = path.join(reproDir(cwd), `${stem}.json`);
  const text = stringify(doc, { lineWidth: 0 });
  let spec: TestSpec;
  try {
    spec = parseSpec(text, fileAbs);
  } catch (err) {
    throw new Error(`Bug ${ctx.bug.id} cannot be reproduced from saved steps: ${errorText(err)}`);
  }
  const caseHash = regressionContentHash(expandSpecCases(spec)[0] ?? spec);

  const active = activateProfile(cwd, opts.profile);
  try {
    const prepared = applyProfile(spec, active.profile);
    const run = await runSpec(prepared, {
      cwd,
      headed: opts.headed,
      trace: opts.trace,
      browser: opts.browser,
      viewport: opts.viewport,
      diagnose: opts.diagnose,
      profile: active.name,
      dryRun: opts.dryRun,
      // Reproductions never replay AI steps from the cache.
      cache: false,
    });
    const assessed = assessReproduction(ctx, run);
    if (!opts.dryRun) {
      fs.mkdirSync(path.dirname(fileAbs), { recursive: true });
      fs.writeFileSync(fileAbs, text);
      const link: ReproLink = {
        bugId: ctx.bug.id,
        exploreId: ctx.explore.id,
        specFile: normRel(cwd, fileAbs),
        createdAt: new Date().toISOString(),
        reproduced: assessed.reproduced,
        lastRunId: run.id,
        specHash: run.specHash,
        updatedAt: run.endedAt,
        caseHash,
        ...(assessed.reason ? { reproductionReason: assessed.reason } : {}),
      };
      // A later pass leaves the original failed run available for verify --last-failure.
      const preserve = run.status === 'passed' && listReproLinks(cwd).some((saved) =>
        saved.specFile === link.specFile && saved.exploreId === link.exploreId &&
        saved.reproduced && saved.caseHash === caseHash,
      );
      if (!preserve) fs.writeFileSync(linkFile, JSON.stringify(link, null, 2));
    }
    return {
      bugId: ctx.bug.id,
      bugTitle: ctx.bug.title,
      exploreId: ctx.explore.id,
      file: normRel(cwd, fileAbs),
      reproduced: assessed.reproduced,
      ...(assessed.reason ? { reproductionReason: assessed.reason } : {}),
      run,
    };
  } finally {
    active.restore();
  }
}

interface FailureRecord {
  runId?: string;
  file?: string;
  error?: string;
  step?: string;
  specHash?: string;
  profile?: string;
  browser?: string;
  viewport?: unknown;
  locale?: string;
  timezone?: string;
  localeOverride?: boolean;
  timezoneOverride?: boolean;
  caseLabel?: string;
}

function savedRun(cwd: string, id?: string): RunResult | undefined {
  if (!id || !isSafeRunId(id)) return;
  const root = path.resolve(cwd, 'runs');
  const file = path.resolve(root, id, 'result.json');
  if (!isInside(root, file) || !fs.existsSync(file)) return;
  try {
    const run = JSON.parse(fs.readFileSync(file, 'utf8')) as RunResult;
    if (run.id === id && Array.isArray(run.steps)) return run;
  } catch {
    // Missing or incomplete evidence cannot certify a fix.
  }
}

/** Recover the original context for older records and tests first created with --no-run. */
function confirmedFailure(
  cwd: string,
  linked: RegressionRecord | undefined,
  repro: ReproLink | undefined,
  previous: RunResult | undefined,
): RegressionRecord['reproduction'] {
  if (linked?.reproduction?.status === 'not-reproduced' || (repro && !repro.reproduced)) return;
  if (linked?.reproduction?.specHash) return linked.reproduction;
  if (repro?.specHash && repro.lastRunId && repro.updatedAt) {
    return { runId: repro.lastRunId, at: repro.updatedAt, status: 'reproduced', specHash: repro.specHash };
  }
  const id = linked?.reproduction?.runId ?? repro?.lastRunId;
  const run = id ? savedRun(cwd, id) : previous;
  if (!run?.specHash || run.status !== 'failed' || run.dryRun) return;
  if (!id) {
    if (!linked || !matchesGeneratedTest(cwd, linked)) return;
    try {
      if (!assessReproduction(findBug(cwd, linked.bugId, linked.exploreId), run).reproduced) return;
    } catch {
      return;
    }
  }
  return { runId: run.id, at: run.endedAt, status: 'reproduced', specHash: run.specHash };
}

/** Rerun the exact test that failed last and report whether the fix holds. */
export async function verifyLastFailure(cwd: string, opts: WorkflowRunOptions = {}): Promise<VerifyResult> {
  const lfFile = lastFailureFile(cwd);
  if (!fs.existsSync(lfFile)) {
    throw new Error('No last failure recorded in .ruvi/last-failure.json. Run a failing test first.');
  }
  let lf: FailureRecord;
  try {
    lf = JSON.parse(fs.readFileSync(lfFile, 'utf8')) as FailureRecord;
  } catch {
    throw new Error('Cannot read .ruvi/last-failure.json. Run a failing test again.');
  }
  const previous = savedRun(cwd, lf.runId);
  const relFile = lf.file ?? previous?.file;
  if (!relFile) throw new Error('The last failure record has no test file.');
  const fileAbs = path.resolve(cwd, relFile);
  if (!isInside(cwd, fileAbs)) {
    throw new Error(`The last failure record points outside the project: ${relFile}`);
  }
  if (!fs.existsSync(fileAbs)) {
    throw new Error(`The test from the last failure no longer exists: ${relFile}`);
  }

  // An unprofiled failure must stay unprofiled even if the shell now sets RUVI_PROFILE.
  const profileName = opts.profile ?? lf.profile ?? previous?.profile ?? '';
  const active = activateProfile(cwd, profileName);
  try {
    const baseSpec = loadSpec(fileAbs, undefined, cwd);
    const baseExpanded = expandSpecCases(baseSpec);
    const label = lf.caseLabel ?? previous?.caseLabel;
    const candidates = label ? baseExpanded.filter((s) => s.caseLabel === label) : baseExpanded;
    const previousHash = previous?.specHash;
    // Case names are display labels and may repeat. Resolve duplicates by the original run.
    const baseSelected = candidates.length === 1 ? candidates[0] : candidates.find((row) =>
      specFingerprint(applyProfile(row, active.profile), previous?.browser, previous?.viewport, active.name, previous?.locale, previous?.timezone) === previousHash,
    );
    if (!baseSelected) {
      return { mode: 'last-failure', passed: false, summary: `NOT VERIFIED — cannot identify the original data row in ${relFile}.` };
    }
    const currentContentHash = regressionContentHash(baseSelected);
    const spec = applyProfile(baseSelected, active.profile);
    const lfBrowser: BrowserName | undefined =
      lf.browser === 'chromium' || lf.browser === 'firefox' || lf.browser === 'webkit' ? lf.browser : undefined;
    const rawViewport = lf.viewport as ViewportConfig | undefined;
    const lfViewport =
      rawViewport &&
      typeof rawViewport.width === 'number' &&
      typeof rawViewport.height === 'number' &&
      rawViewport.width > 0 &&
      rawViewport.height > 0
        ? rawViewport
        : undefined;
    const lfLocale = lf.localeOverride && typeof lf.locale === 'string' && lf.locale.trim() ? lf.locale : undefined;
    const lfTimezone = lf.timezoneOverride && typeof lf.timezone === 'string' && lf.timezone.trim() ? lf.timezone : undefined;
    const run = await runSpec(spec, {
      cwd,
      headed: opts.headed,
      trace: opts.trace,
      browser: opts.browser ?? lfBrowser,
      viewport: opts.viewport ?? lfViewport,
      ...(lfLocale ? { locale: lfLocale } : {}),
      ...(lfTimezone ? { timezone: lfTimezone } : {}),
      diagnose: opts.diagnose,
      profile: active.name,
      dryRun: opts.dryRun,
      recordFailure: false,
      // Verification must never create a missing baseline and call that a pass.
      requireBaselines: true,
      // Verification must rerun every step for real.
      cache: false,
    });
    const failedStep = run.steps.find((s) => s.status === 'failed');
    const currentError = [failedStep?.error, run.error].filter(Boolean).join('\n');
    const currentInfra = isInfrastructureError(currentError) || run.diagnosis?.cause === 'environment';
    const previousError = [
      lf.error,
      previous?.error,
      ...(previous?.steps ?? []).filter((s) => s.status === 'failed').map((s) => s.error),
    ]
      .filter(Boolean)
      .join('\n');
    const previousHadFailedStep = !!lf.step || (previous?.steps ?? []).some((s) => s.status === 'failed');
    const previousInfra =
      isInfrastructureError(previousError) ||
      previous?.diagnosis?.cause === 'environment' ||
      !previousHadFailedStep;
    const previousWasNotFailure = !previous || previous.status !== 'failed' || previous.dryRun;
    const changed = !previousHash || run.specHash !== previousHash || (!!lf.specHash && lf.specHash !== previousHash);
    const realPass = run.status === 'passed' && !run.dryRun;
    const relNorm = normRel(cwd, fileAbs);
    const records = listRegressions(cwd);
    const linked = records.find((r) => normRel(cwd, r.testFile) === relNorm);
    const repro = linked ? undefined : listReproLinks(cwd).find((r) => normRel(cwd, r.specFile) === relNorm);
    const proof = linked || repro ? confirmedFailure(cwd, linked, repro, previous) : undefined;
    const reproductionUnconfirmed = !!(linked || repro) && !proof;
    const proofHash = proof?.specFile
      ? specFingerprint({ ...spec, file: path.resolve(cwd, proof.specFile) }, run.browser, run.viewport, run.profile, run.locale, run.timezone)
      : run.specHash;
    // A separate reproduce command may have run on a different deployment.
    // Compare the destination before promotion can update or recreate its file.
    const destination = repro && records.find((r) => r.bugId === repro.bugId && r.exploreId === repro.exploreId);
    const contextChanged = (!!proof && proofHash !== proof.specHash) ||
      (!!destination?.reproduction && !matchesReproduction(cwd, destination, spec, run));
    // A saved bug case is immutable evidence. If the test assertion was edited,
    // a passing run proves only the edited check, not the original bug.
    let expectedCaseHash = linked?.caseHash ?? repro?.caseHash;
    if (!expectedCaseHash && (linked || repro)) {
      try {
        const ctx = findBug(cwd, linked?.bugId ?? repro!.bugId, linked?.exploreId ?? repro!.exploreId);
        expectedCaseHash = canonicalCaseHash(cwd, ctx);
      } catch {
        // Older records without an explore folder keep the previous hash checks.
      }
    }
    const caseEdited = !!expectedCaseHash && currentContentHash !== expectedCaseHash;
    const passed =
      realPass && !changed && !previousInfra && !previousWasNotFailure && !reproductionUnconfirmed && !caseEdited && !contextChanged;
    let bugId = linked?.bugId ?? repro?.bugId;
    let regression = linked?.testFile;
    let record = linked;
    let promotionNote = '';

    if (record && !opts.dryRun && !contextChanged) {
      record.lastRun = { runId: run.id, status: realPass ? 'passed' : 'failed', at: run.endedAt };
      if (passed) {
        record.reproduction = proof;
        record.verified = true;
        record.verifiedAt = run.endedAt;
        record.verifiedRunId = run.id;
      } else {
        record.verified = false;
        delete record.verifiedAt;
        delete record.verifiedRunId;
      }
      saveRegression(cwd, record);
    } else if (passed && repro && proof && !opts.dryRun) {
      // The fix holds: promote the reproduction into a permanent, verified regression test.
      // Never overwrite a different file at the same path; pick a free name instead.
      try {
        const ctx = findBug(cwd, repro.bugId, repro.exploreId);
        if (canonicalCaseHash(cwd, ctx) !== currentContentHash) throw new Error('Saved explore case changed.');
        const promoted = await createRegressionFromContext(cwd, ctx, {
          run: false, profile: profileName, browser: run.browser, viewport: run.viewport,
        });
        if (promoted.record.caseHash === currentContentHash && matchesGeneratedTest(cwd, promoted.record)) {
          record = promoted.record;
          regression = record.testFile;
          record.verified = true;
          record.verifiedAt = run.endedAt;
          record.verifiedRunId = run.id;
          record.lastRun = { runId: run.id, status: 'passed', at: run.endedAt };
          if (record.reproduction?.status !== 'reproduced') {
            record.reproduction = { ...proof, specFile: repro.specFile };
          }
          delete record.reproductionReason;
          saveRegression(cwd, record);
          bugId = record.bugId;
        } else {
          promotionNote = ' The existing regression was edited and was left unchanged.';
        }
      } catch (err) {
        promotionNote = ` Could not save the regression test. ${errorText(err)}`;
      }
    }

    const previousLabel = lf.runId ? `previous run ${lf.runId}` : 'the previous run';
    let summary: string;
    if (opts.dryRun) {
      summary = `NOT VERIFIED — dry run for ${relFile}. A real run is required to verify a fix.`;
    } else if (run.status !== 'passed' && currentInfra) {
      summary = `INCONCLUSIVE — ${relFile} could not run because the application or environment was unavailable, so no fix is verified.${run.error ? ` ${run.error.split('\n')[0]}` : ''}`;
    } else if (run.status !== 'passed') {
      summary = `STILL FAILING — ${relFile} failed again.${run.diagnosis?.summary ? ` ${run.diagnosis.summary}` : ''}`;
    } else if (previousWasNotFailure) {
      summary = `NOT VERIFIED — the last-failure record does not point to a failed run.`;
    } else if (previousInfra) {
      summary = `INCONCLUSIVE — the previous failure was an environment error, not a product bug, so a pass does not verify a fix.`;
    } else if (reproductionUnconfirmed) {
      summary = `NOT VERIFIED — the bug was not reproduced, so this pass cannot verify a fix or save a verified regression.`;
    } else if (caseEdited) {
      summary = `NOT VERIFIED — ${relFile} no longer matches the original bug case, so a pass cannot verify a fix. Restore the generated test or run reproduce again.`;
    } else if (contextChanged) {
      summary = `NOT VERIFIED — ${relFile} was reproduced with different test settings. Restore the original target, profile, browser and viewport, then retry.`;
    } else if (!previousHash) {
      summary = 'NOT VERIFIED — the old run is missing its test fingerprint. Run the failing test again.';
    } else if (changed) {
      summary = `NOT VERIFIED — ${relFile} or its test settings changed since the last failure. Restore the test, then rerun verify.`;
    } else {
      const linkedNote = regression ? ` Regression test saved: ${regression}` : promotionNote;
      summary = `FIX VERIFIED — ${relFile} passes now with the same test, so the failure from ${previousLabel} no longer reproduces.${linkedNote}`;
    }
    return {
      mode: 'last-failure',
      passed,
      summary,
      ...(regression ? { regression } : {}),
      ...(bugId ? { bugId } : {}),
      run,
      previous: {
        runId: lf.runId ?? '',
        ...(lf.file ? { file: lf.file } : {}),
        ...(lf.error ? { error: lf.error } : {}),
      },
    };
  } finally {
    active.restore();
  }
}

/** Verify all tests affected by the git diff between two refs (before and after). */
export async function verifyBetween(
  cwd: string,
  before: string,
  after: string,
  opts: WorkflowRunOptions = {},
): Promise<VerifyResult> {
  const tree = resolveGitTree(after, cwd);
  const changed = gitDiffBetween(before, tree, cwd);
  const matchedAtStart = checkoutMatchesTree(tree, cwd);
  const inputs = opts.inputs && opts.inputs.length > 0 ? opts.inputs : [defaultTestsDir(cwd)];
  const active = activateProfile(cwd, opts.profile);
  try {
    const selection = selectAffectedTests(changed, inputs, cwd);
    const runs: RunResult[] = [];
    for (const t of selection.tests) {
      const fileAbs = path.resolve(cwd, t.file);
      // Data-driven tests must run every case, just like "ruvi run".
      const cases = expandSpecCases(loadSpec(fileAbs, undefined, cwd)).map((s) => applyProfile(s, active.profile));
      for (const spec of cases) {
        const run = await runSpec(spec, {
          cwd,
          headed: opts.headed,
          trace: opts.trace,
          browser: opts.browser,
          viewport: opts.viewport,
          diagnose: opts.diagnose,
          profile: active.name,
          dryRun: opts.dryRun,
          // Verification must not create a baseline and report success.
          requireBaselines: true,
          cache: false,
        });
        runs.push(run);
      }
    }
    const failed = runs.filter((r) => r.status !== 'passed');
    // The report describes the local run. Only credit --after when its tracked files match.
    const matchesRevision = matchedAtStart && checkoutMatchesTree(tree, cwd);
    const passed = matchesRevision && !opts.dryRun && failed.length === 0 && selection.skipped.length === 0;
    const lines: string[] = [];
    lines.push(`Diff ${before}..${after}: ${changed.length} changed file(s), ${selection.tests.length} affected test(s).`);
    for (const t of selection.tests) {
      const fileRuns = runs.filter((x) => normRel(cwd, x.file) === normRel(cwd, t.file));
      if (fileRuns.length === 0) {
        lines.push(`  [SKIP] ${t.file}`);
        lines.push('    not run');
        continue;
      }
      const fileFailed = fileRuns.filter((r) => r.status !== 'passed').length;
      const meta = fileRuns.length > 1 ? ` — ${fileRuns.length - fileFailed}/${fileRuns.length} case(s) passed` : ` — ${fileRuns[0].durationMs} ms`;
      lines.push(`  [${fileFailed === 0 ? 'PASS' : 'FAIL'}] ${t.file}${meta}`);
    }
    for (const s of selection.skipped) lines.push(`  [INVALID] ${s.file}: ${s.error}`);
    if (opts.dryRun) {
      lines.push('NOT VERIFIED — dry run only. Run without --dry-run to verify a fix.');
    } else if (!matchesRevision) {
      lines.push(`NOT VERIFIED — tracked files differ from --after ${after}. These results describe the local checkout only.`);
    } else if (selection.tests.length === 0 && selection.skipped.length === 0) {
      lines.push('No tests are affected by this diff. Nothing to verify.');
    } else if (passed) {
      lines.push('VERIFIED — all affected tests pass.');
    } else {
      lines.push(`VERIFY FAILED — ${failed.length} test(s) failed${selection.skipped.length > 0 ? `, ${selection.skipped.length} invalid test(s)` : ''}.`);
    }
    return {
      mode: 'diff',
      passed,
      summary: lines.join('\n'),
      runs,
      affected: selection.tests.map((t) => t.file),
      invalid: selection.skipped,
    };
  } finally {
    active.restore();
  }
}
