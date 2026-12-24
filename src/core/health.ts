import fs from 'node:fs';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { addMemory } from './memory.js';
import type { RunResult } from './types.js';

/**
 * Test health: local run history, flaky detection, and a quarantine list in
 * .ruvi/config.yaml. Quarantined tests are skipped by `ruvi run` unless
 * --include-quarantined is given; when that flag is used, their failures do
 * not fail the run.
 */

export interface QuarantineEntry {
  file: string;
  reason?: string;
  addedAt: string;
}

export interface HistoryEntry {
  runId: string;
  status: 'passed' | 'failed';
  at: string;
}

export interface HistoryData {
  tests: Record<string, HistoryEntry[]>;
}

export interface TestStats {
  file: string;
  runs: number;
  passed: number;
  failed: number;
  passRate: number;
  lastStatus?: 'passed' | 'failed';
  lastAt?: string;
  flaky: boolean;
}

const HISTORY_LIMIT = 30;
const FLAKY_WINDOW = 20;

export function configFile(cwd = process.cwd()): string {
  return path.join(cwd, '.ruvi', 'config.yaml');
}

export function historyFile(cwd = process.cwd()): string {
  return path.join(cwd, '.ruvi', 'history.json');
}

/** Path used as the key for a test: relative to the project folder with "/" separators. */
export function normalizeTestPath(cwd: string, file: string): string {
  const abs = path.isAbsolute(file) ? file : path.resolve(cwd, file);
  const rel = path.relative(cwd, abs);
  return (rel && !rel.startsWith('..') ? rel : abs).split(path.sep).join('/');
}

export function loadQuarantine(cwd = process.cwd()): QuarantineEntry[] {
  const file = configFile(cwd);
  if (!fs.existsSync(file)) return [];
  try {
    const doc = parse(fs.readFileSync(file, 'utf8')) as { quarantine?: unknown } | null;
    const list = Array.isArray(doc?.quarantine) ? doc!.quarantine : [];
    const out: QuarantineEntry[] = [];
    for (const item of list) {
      if (typeof item === 'string' && item.trim()) {
        out.push({ file: normalizeTestPath(cwd, item), addedAt: '' });
      } else if (item && typeof item === 'object') {
        const o = item as { file?: unknown; reason?: unknown; addedAt?: unknown };
        if (typeof o.file === 'string' && o.file.trim()) {
          out.push({
            file: normalizeTestPath(cwd, o.file),
            reason: typeof o.reason === 'string' ? o.reason : undefined,
            addedAt: typeof o.addedAt === 'string' ? o.addedAt : '',
          });
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

function saveQuarantine(cwd: string, entries: QuarantineEntry[]): void {
  const file = configFile(cwd);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const existing = fs.existsSync(file) ? ((parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown> | null) ?? {}) : {};
  const doc = { ...(existing && typeof existing === 'object' ? existing : {}), quarantine: entries };
  fs.writeFileSync(file, stringify(doc, { lineWidth: 0 }));
}

export function addQuarantine(cwd: string, file: string, reason?: string): QuarantineEntry {
  const abs = path.isAbsolute(file) ? file : path.resolve(cwd, file);
  if (!fs.existsSync(abs)) throw new Error(`Test file not found: ${file}`);
  const key = normalizeTestPath(cwd, abs);
  const entries = loadQuarantine(cwd);
  const found = entries.find((e) => e.file === key);
  if (found) {
    if (reason) found.reason = reason;
    saveQuarantine(cwd, entries);
    return found;
  }
  const entry: QuarantineEntry = { file: key, addedAt: new Date().toISOString() };
  if (reason) entry.reason = reason;
  entries.push(entry);
  saveQuarantine(cwd, entries);
  return entry;
}

export function removeQuarantine(cwd: string, file: string): boolean {
  const key = normalizeTestPath(cwd, file);
  const entries = loadQuarantine(cwd);
  const next = entries.filter((e) => e.file !== key);
  if (next.length === entries.length) return false;
  saveQuarantine(cwd, next);
  return true;
}

export function isQuarantined(cwd: string, file: string, entries?: QuarantineEntry[]): boolean {
  const key = normalizeTestPath(cwd, file);
  return (entries ?? loadQuarantine(cwd)).some((e) => e.file === key);
}

export function loadHistory(cwd = process.cwd()): HistoryData {
  const file = historyFile(cwd);
  if (!fs.existsSync(file)) return { tests: {} };
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as HistoryData;
    if (doc && typeof doc === 'object' && doc.tests && typeof doc.tests === 'object') return doc;
  } catch {
    // a broken history file must not stop a run
  }
  return { tests: {} };
}

/** Add one run to the local history. Dry runs are not recorded. */
export function recordHistory(cwd: string, result: RunResult): void {
  if (result.dryRun) return;
  const key = normalizeTestPath(cwd, result.file);
  const data = loadHistory(cwd);
  const list = data.tests[key] ?? [];
  const previous = list[list.length - 1]?.status;
  const next = result.status === 'passed' ? 'passed' : 'failed';
  list.push({
    runId: result.id,
    status: next,
    at: result.endedAt,
  });
  // A regression and fix (for example pass, fail, pass) is not flaky. Flaky needs
  // repeated alternating outcomes: at least three status changes in the window.
  if (previous && previous !== next && statusFlips(list.slice(-FLAKY_WINDOW)) >= 3) {
    addMemory('flaky', `Test ${key} flipped between passed and failed several times; it may be flaky.`, cwd);
  }
  data.tests[key] = list.slice(-HISTORY_LIMIT);
  try {
    fs.mkdirSync(path.dirname(historyFile(cwd)), { recursive: true });
    fs.writeFileSync(historyFile(cwd), JSON.stringify(data, null, 2));
  } catch {
    // history write failure must not fail the run
  }
}

/** Number of times the status changed between passed and failed in a run list. */
function statusFlips(list: HistoryEntry[]): number {
  let flips = 0;
  for (let i = 1; i < list.length; i++) {
    if (list[i].status !== list[i - 1].status) flips++;
  }
  return flips;
}

export function testStats(cwd = process.cwd()): TestStats[] {
  const data = loadHistory(cwd);
  const out: TestStats[] = [];
  for (const [file, list] of Object.entries(data.tests)) {
    const recent = list.slice(-FLAKY_WINDOW);
    const passed = recent.filter((e) => e.status === 'passed').length;
    const failed = recent.filter((e) => e.status === 'failed').length;
    const last = recent[recent.length - 1];
    out.push({
      file,
      runs: recent.length,
      passed,
      failed,
      passRate: recent.length > 0 ? Math.round((passed / recent.length) * 100) : 0,
      lastStatus: last?.status,
      lastAt: last?.at,
      // Flaky = both outcomes and at least three flips (a regression and fix is not flaky).
      flaky: passed > 0 && failed > 0 && statusFlips(recent) >= 3,
    });
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

/** Add every flaky test from the run history to the quarantine list. */
export function scanFlaky(cwd = process.cwd()): QuarantineEntry[] {
  const stats = testStats(cwd).filter((s) => s.flaky);
  const existing = loadQuarantine(cwd);
  const added: QuarantineEntry[] = [];
  for (const s of stats) {
    if (existing.some((e) => e.file === s.file)) continue;
    const reason = `flaky: ${s.passed} passed, ${s.failed} failed in the last ${s.runs} run(s)`;
    const entry: QuarantineEntry = { file: s.file, reason, addedAt: new Date().toISOString() };
    existing.push(entry);
    added.push(entry);
  }
  if (added.length > 0) saveQuarantine(cwd, existing);
  return added;
}
