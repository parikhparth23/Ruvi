import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Platform, Step } from './types.js';

export interface CacheEntry {
  value: unknown;
  savedAt: string;
}

export type CacheData = Record<string, CacheEntry>;

/** Keep each data row and browser in its own file so runs cannot evict one another. */
export function cacheFile(specFile: string, cwd = process.cwd(), scope = ''): string {
  const id = cacheIdFor(path.resolve(cwd, specFile));
  const suffix = scope ? '-' + crypto.createHash('sha256').update(scope).digest('hex').slice(0, 24) : '';
  return path.join(cacheDir(cwd), `${id}${suffix}.json`);
}

export function cacheDir(cwd = process.cwd()): string {
  return path.join(cwd, '.ruvi', 'cache');
}

export function loadCache(file: string): CacheData {
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as CacheData;
    }
  } catch {
    // a broken cache must not stop a run
  }
  return {};
}

export function saveCache(file: string, data: CacheData): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

export function cacheIdFor(specFile: string): string {
  return crypto.createHash('sha1').update(path.resolve(specFile)).digest('hex').slice(0, 16);
}

// A saved result cannot perform an action or verify a live assertion.
export function isCacheable(step: Step): boolean {
  return step.kind === 'query' && !step.secret;
}

/**
 * Key for one AI step: the test fingerprint (scope) plus the platform and the
 * resolved step. A changed test, browser, viewport, profile or variable gives a
 * new key, so the old entry is never replayed.
 */
export function stepCacheKey(platform: Platform, step: Step, scope = '', index = 0): string | undefined {
  if (!isCacheable(step)) return undefined;
  const hash = crypto
    .createHash('sha256')
    // Older entries may have come from failed runs.
    .update(`query-v3|${platform}|${index}|${JSON.stringify(step)}`)
    .digest('hex')
    .slice(0, 32);
  return scope ? `${scope.slice(0, 24)}-${hash}` : hash;
}

/** Drop entries that belong to another test fingerprint. */
export function pruneCache(data: CacheData, scope: string): CacheData {
  if (!scope) return {};
  const prefix = `${scope.slice(0, 24)}-`;
  const out: CacheData = {};
  for (const [key, entry] of Object.entries(data)) {
    if (key.startsWith(prefix)) out[key] = entry;
  }
  return out;
}

/** Remove saved replay entries. Returns the number of cache files removed. */
export function clearCache(cwd = process.cwd(), specFile?: string): number {
  const dir = cacheDir(cwd);
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return 0;
  const id = specFile ? cacheIdFor(path.resolve(cwd, specFile)) : undefined;
  let removed = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    // Include legacy files without a scope, but leave other files and directories intact.
    const match = /^([a-f0-9]{16})(?:-[a-f0-9]{24})?\.json$/.exec(entry.name);
    if (!entry.isFile() || !match || (id && id !== match[1])) continue;
    fs.rmSync(path.join(dir, entry.name), { force: true });
    removed++;
  }
  return removed;
}
