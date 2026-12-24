import fs from 'node:fs';
import path from 'node:path';
import { firstErrorLine, errorSignature } from './errors.js';
import { isInside } from './security.js';
import type { RunResult } from './types.js';

export interface FailureCluster {
  key: string;
  title: string;
  cause: string;
  count: number;
  tests: Array<{
    runId: string;
    file: string;
    name: string;
    failedAt: string;
    step?: string;
    error?: string;
    pageUrl?: string;
  }>;
}

function normalizeForCluster(text: string): string {
  return text
    .toLowerCase()
    .replace(/"[^"]*"/g, '"…"')
    .replace(/'[^']*'/g, "'…'")
    .replace(/\b\d[\d,.]*\b/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

/** Group failed runs that share the same underlying diagnosis or error signature. */
export function clusterFailures(results: RunResult[]): FailureCluster[] {
  const map = new Map<string, FailureCluster>();
  for (const run of results) {
    if (run.status !== 'failed') continue;
    const steps = Array.isArray(run.steps) ? run.steps : [];
    const step = steps.find((s) => s.status === 'failed');
    const error = step?.error ?? run.error ?? '';
    const cause = run.diagnosis?.cause ?? 'unknown';
    const base = run.diagnosis?.summary || firstErrorLine(error) || 'Unknown failure';
    const signature = normalizeForCluster(run.diagnosis?.summary || errorSignature(error)) || 'unknown';
    const key = `${cause}:${signature}`;
    let cluster = map.get(key);
    if (!cluster) {
      cluster = { key, title: base.replace(/\s+/g, ' ').trim(), cause, count: 0, tests: [] };
      map.set(key, cluster);
    }
    cluster.count++;
    cluster.tests.push({
      runId: run.id,
      file: run.file,
      name: run.name,
      failedAt: run.endedAt,
      ...(step ? { step: step.title } : {}),
      ...(error ? { error: firstErrorLine(error).slice(0, 300) } : {}),
      ...(step?.pageUrl ? { pageUrl: step.pageUrl } : {}),
    });
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
}

export function runsRoot(cwd = process.cwd()): string {
  return path.join(cwd, 'runs');
}

/** A plain run folder name under runs/. No path separators, no traversal. */
export function isSafeRunId(value: string): boolean {
  return value !== '.' && value !== '..' && /^[A-Za-z0-9._-]+$/.test(value);
}

/** Read one run by a safe run id inside ./runs, or "latest" / "latest-failed". */
export function loadRunResult(cwd: string, selector: string): RunResult {
  const root = path.resolve(runsRoot(cwd));
  const tryFile = (file: string): RunResult | undefined => {
    try {
      if (!fs.existsSync(file)) return undefined;
      const data = JSON.parse(fs.readFileSync(file, 'utf8')) as RunResult;
      if (data && typeof data === 'object' && typeof data.id === 'string' && typeof data.status === 'string') return data;
    } catch {
      // ignore broken result files
    }
    return undefined;
  };
  if (selector === 'latest' || selector === 'latest-failed') {
    const all = loadAllRunResults(cwd);
    if (selector === 'latest') {
      if (all.length === 0) throw new Error('No runs found in ./runs. Run a test first.');
      return all.sort((a, b) => b.endedAt.localeCompare(a.endedAt))[0];
    }
    const failed = all.filter((r) => r.status === 'failed');
    if (failed.length === 0) throw new Error('No failed runs found in ./runs.');
    return failed.sort((a, b) => b.endedAt.localeCompare(a.endedAt))[0];
  }
  if (!isSafeRunId(selector)) {
    throw new Error(`Invalid run id: ${selector}. Use "latest", "latest-failed", or a run id from ./runs.`);
  }
  const runDir = path.resolve(root, selector);
  const resultFile = path.join(runDir, 'result.json');
  if (path.dirname(runDir) !== root || !isInside(root, runDir) || !isInside(root, resultFile)) {
    throw new Error(`Invalid run id: ${selector}. Use "latest", "latest-failed", or a run id from ./runs.`);
  }
  const res = tryFile(resultFile);
  if (res) return { ...res, id: selector };
  throw new Error(`Run not found: ${selector}. Look in ./runs, or use "latest".`);
}

/** All readable run results (oldest to newest by endedAt). */
export function loadAllRunResults(cwd = process.cwd()): RunResult[] {
  const root = path.resolve(runsRoot(cwd));
  if (!fs.existsSync(root)) return [];
  const out: RunResult[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !isSafeRunId(entry.name)) continue;
    const file = path.join(root, entry.name, 'result.json');
    if (!isInside(root, file)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8')) as RunResult;
      if (data && typeof data === 'object' && typeof data.status === 'string') {
        // The folder name is authoritative. Never use run.id from the file for paths.
        out.push({ ...data, id: entry.name });
      }
    } catch {
      // skip incomplete runs
    }
  }
  return out.sort((a, b) => a.endedAt.localeCompare(b.endedAt));
}

/** Latest run result per test file. */
export function latestRunPerTest(cwd = process.cwd()): RunResult[] {
  const latest = new Map<string, RunResult>();
  for (const run of loadAllRunResults(cwd)) {
    const key = run.file || run.name;
    const current = latest.get(key);
    if (!current || run.endedAt >= current.endedAt) latest.set(key, run);
  }
  return [...latest.values()];
}

/**
 * Failed runs that are still unresolved. Keeps every failure after the last
 * real passing run for each test/case/browser/viewport/profile, so repeated
 * failures and matrix runs are not hidden. Older failures fixed by a later
 * pass are left out.
 */
export function unresolvedFailureRuns(cwd = process.cwd()): RunResult[] {
  const groups = new Map<string, RunResult[]>();
  for (const run of loadAllRunResults(cwd)) {
    const key = [
      run.file || run.name,
      run.caseLabel ?? '',
      run.browser ?? '',
      JSON.stringify(run.viewport ?? null),
      run.profile ?? '',
    ].join('\u0000');
    const list = groups.get(key) ?? [];
    list.push(run);
    groups.set(key, list);
  }
  const out: RunResult[] = [];
  for (const runs of groups.values()) {
    let current: RunResult[] = [];
    for (const run of runs) {
      if (run.status === 'passed' && !run.dryRun) {
        current = [];
      } else if (run.status === 'failed') {
        current.push(run);
      }
    }
    out.push(...current);
  }
  return out.sort((a, b) => a.endedAt.localeCompare(b.endedAt));
}

/** Load runs by id (or use unresolved failures) and cluster them. */
export function clusterRuns(cwd = process.cwd(), runSelectors?: string[]): FailureCluster[] {
  const results =
    runSelectors && runSelectors.length > 0
      ? runSelectors.map((sel) => loadRunResult(cwd, sel))
      : unresolvedFailureRuns(cwd);
  return clusterFailures(results);
}

export function formatClusters(clusters: FailureCluster[]): string {
  if (clusters.length === 0) return 'No failed runs to cluster.';
  const total = clusters.reduce((n, c) => n + c.count, 0);
  const lines: string[] = [`${total} failed test(s) grouped into ${clusters.length} cluster(s):`];
  clusters.forEach((c, i) => {
    lines.push('');
    lines.push(`${i + 1}. [${c.count}] ${c.title} (cause: ${c.cause})`);
    for (const t of c.tests.slice(0, 8)) {
      lines.push(`   - ${t.file}${t.step ? ` · ${t.step}` : ''} · run ${t.runId}`);
    }
    if (c.tests.length > 8) lines.push(`   - ...and ${c.tests.length - 8} more`);
  });
  return lines.join('\n');
}
