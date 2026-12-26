import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Platform, Step } from './types.js';

export interface CacheEntry {
  value: unknown;
  savedAt: string;
}

export type CacheData = Record<string, CacheEntry>;

export function cacheFile(specFile: string, cwd = process.cwd()): string {
  const id = crypto.createHash('sha1').update(path.resolve(specFile)).digest('hex').slice(0, 16);
  return path.join(cwd, '.ruvi', 'cache', `${id}.json`);
}

export function cacheDir(cwd = process.cwd()): string {
  return path.join(cwd, '.ruvi', 'cache');
}

export function loadCache(file: string): CacheData {
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed as CacheData;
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

/** Only AI steps are cached. Deterministic steps always run for real. */
const CACHEABLE_KINDS = new Set<Step['kind']>(['act', 'tap', 'input', 'assert', 'query']);

export function isCacheable(step: Step): boolean {
  return CACHEABLE_KINDS.has(step.kind);
}

/**
 * Key for one AI step: the test fingerprint (scope) plus the platform and the
 * resolved step. A changed test, browser, viewport, profile or variable gives a
 * new key, so the old entry is never replayed.
 */
export function stepCacheKey(platform: Platform, step: Step, scope = ''): string | undefined {
  if (!isCacheable(step)) return undefined;
  const hash = crypto
    .createHash('sha256')
    .update(`${platform}|${JSON.stringify(step)}`)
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
  if (specFile) {
    const file = cacheFile(specFile, cwd);
    if (!fs.existsSync(file)) return 0;
    fs.rmSync(file, { force: true });
    return 1;
  }
  const dir = cacheDir(cwd);
  if (!fs.existsSync(dir)) return 0;
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.json'));
  fs.rmSync(dir, { recursive: true, force: true });
  return files.length;
}
