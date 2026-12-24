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

/**
 * AI steps are never replayed from a cache. These helpers stay for
 * compatibility with old code and tests; the runner does not use them.
 */
export function cacheIdFor(specFile: string): string {
  return crypto.createHash('sha1').update(path.resolve(specFile)).digest('hex').slice(0, 16);
}

export function isCacheable(_step: Step): boolean {
  return false;
}

export function stepCacheKey(_platform: Platform, _step: Step): string | undefined {
  return undefined;
}
