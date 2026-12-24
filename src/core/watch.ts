import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const IGNORED_DIRS = new Set([
  'node_modules', '.git', 'dist', 'runs', 'explores', '.ruvi', 'midscene_run',
  'playwright-report', 'test-results', '.next', '.cache', 'coverage',
]);

function contentHash(file: string): string {
  try {
    return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return '';
  }
}

/**
 * Map of project-relative file paths to their content signature. Used by watch
 * mode. The signature includes a content hash, so edits are caught even when a
 * tool restores the old mtime and size.
 */
export function listWatchFiles(cwd = process.cwd()): Record<string, string> {
  const out: Record<string, string> = {};
  const addFile = (abs: string) => {
    try {
      const st = fs.statSync(abs);
      if (!st.isFile()) return;
      out[path.relative(cwd, abs).split(path.sep).join('/')] = `${st.mtimeMs}:${st.size}:${contentHash(abs)}`;
    } catch {
      // A file may disappear while scanning.
    }
  };
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) {
          // Project profiles are an input to test runs; other .ruvi files are outputs.
          if (entry.name === '.ruvi' && path.resolve(dir) === path.resolve(cwd)) {
            addFile(path.join(abs, 'config.yaml'));
          }
          continue;
        }
        if (entry.name.endsWith('.app')) continue;
        walk(abs);
      } else if (entry.isFile()) {
        addFile(abs);
      }
    }
  };
  walk(cwd);
  return out;
}

/** Files added, changed, or removed between two snapshots. */
export function diffSnapshots(before: Record<string, string>, after: Record<string, string>): string[] {
  const changed = new Set<string>();
  for (const key of Object.keys(after)) {
    if (before[key] === undefined || before[key] !== after[key]) changed.add(key);
  }
  for (const key of Object.keys(before)) {
    if (after[key] === undefined) changed.add(key);
  }
  return [...changed].sort();
}
