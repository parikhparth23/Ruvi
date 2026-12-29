import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { errorMessage } from '../drivers/util.js';
import { findTestFiles, loadSpec } from './spec.js';

interface SelectionOptions {
  sharded?: boolean;
}

export interface AffectedTest {
  file: string;
  name: string;
  platform: string;
  reasons: string[];
  score: number;
}

export interface AffectedResult {
  base: string;
  changedFiles: string[];
  tests: AffectedTest[];
  skipped: Array<{ file: string; error: string }>;
}

/** Words that are too common to link a changed file to a test. */
const STOP_WORDS = new Set([
  'src', 'app', 'apps', 'lib', 'libs', 'tests', 'test', 'spec', 'specs', 'index', 'main', 'file', 'files',
  'page', 'pages', 'web', 'site', 'docs', 'doc', 'dist', 'build', 'config', 'json', 'yaml', 'yml', 'ts',
  'tsx', 'js', 'jsx', 'css', 'html', 'md', 'txt', 'png', 'svg', 'public', 'assets', 'components', 'utils', 'core',
  'server', 'cli', 'node', 'www', 'static',
]);

function runGit(args: string[], cwd: string): { ok: boolean; out: string } {
  const res = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 15_000 });
  // Keep diagnostics out of successful output. A path may contain whitespace,
  // including newlines, so only strip whitespace from error messages.
  if (res.error || res.status !== 0) {
    return { ok: false, out: res.error?.message ?? (res.stderr || res.stdout || 'Git failed').trim() };
  }
  return { ok: true, out: res.stdout };
}

/** Reject base refs that look like git options. */
export function checkBaseRef(baseRef: string): void {
  if (!baseRef || baseRef.startsWith('-')) {
    throw new Error(`Invalid base ref "${baseRef}". Use a branch, tag, or commit name.`);
  }
}

/** Files changed since a base ref (working tree + staged + untracked), relative to cwd. */
export function gitChangedFiles(baseRef = 'HEAD', cwd = process.cwd()): string[] {
  checkBaseRef(baseRef);
  const inside = runGit(['rev-parse', '--is-inside-work-tree'], cwd);
  if (!inside.ok || inside.out.trim() !== 'true') {
    throw new Error(`"${cwd}" is not a git repository. Run this command inside a git repo.`);
  }
  const top = runGit(['rev-parse', '--show-toplevel'], cwd);
  if (!top.ok) throw new Error(`Cannot find the Git repository root: ${top.out}`);
  const repoRoot = top.out.replace(/\r?\n$/, '');
  // Run both commands from the root. --full-name alone still scopes untracked
  // files to the worker's subdirectory. NUL separators disable Git path quoting.
  const diff = runGit(['diff', '--name-only', '-z', '--no-renames', '--end-of-options', baseRef, '--'], repoRoot);
  if (!diff.ok) {
    throw new Error(`git diff failed for base "${baseRef}": ${diff.out}. Check the ref name (for example --base origin/main).`);
  }
  const untracked = runGit(['ls-files', '-z', '--others', '--exclude-standard'], repoRoot);
  if (!untracked.ok) throw new Error(`Cannot list untracked files: ${untracked.out}`);
  const all = new Set<string>();
  const isAgentOutput = (p: string) => /^(runs|explores|\.ruvi)\//.test(p);
  for (const result of [diff, untracked]) {
    for (const file of result.out.split('\0')) {
      if (!file) continue;
      const rel = norm(path.relative(cwd, path.resolve(repoRoot, file)));
      if (rel && !isAgentOutput(rel) && !isAgentOutput(file)) all.add(rel);
    }
  }
  return [...all].sort();
}

/** Pin a moving ref such as HEAD once for selection and both checkout checks. */
export function resolveGitTree(ref: string, cwd: string): string {
  checkBaseRef(ref);
  const tree = runGit(['rev-parse', '--verify', '--end-of-options', `${ref}^{tree}`], cwd);
  if (!tree.ok) throw new Error(`Cannot resolve Git ref "${ref}": ${tree.out}`);
  return tree.out.trim();
}

/** Check the tracked working tree, including staged edits, without switching branches. */
export function checkoutMatchesTree(tree: string, cwd: string): boolean {
  // Running a check updates these files even when the application and tests are unchanged.
  const paths = [':/', ':(exclude).ruvi/history.json', ':(exclude).ruvi/last-failure.json', ':(exclude).ruvi/memory.json'];
  const diff = spawnSync('git', ['-C', cwd, 'diff', '--quiet', '--no-ext-diff', '--end-of-options', tree, '--', ...paths], {
    encoding: 'utf8', timeout: 15_000,
  });
  if (diff.status === 0) return true;
  if (diff.status === 1) return false;
  throw new Error(`Cannot compare the working tree: ${diff.error?.message ?? diff.stderr?.trim() ?? 'Git failed'}`);
}

/** Files changed between two git refs (for example before..after), relative to cwd. */
export function gitDiffBetween(before: string, after: string, cwd = process.cwd()): string[] {
  checkBaseRef(before);
  checkBaseRef(after);
  const inside = runGit(['rev-parse', '--is-inside-work-tree'], cwd);
  if (!inside.ok || inside.out.trim() !== 'true') {
    throw new Error(`"${cwd}" is not a git repository. Run this command inside a git repo.`);
  }
  const top = runGit(['rev-parse', '--show-toplevel'], cwd);
  if (!top.ok) throw new Error(`Cannot find the Git repository root: ${top.out}`);
  const repoRoot = top.out.replace(/\r?\n$/, '');
  const diff = runGit(
    ['diff', '--name-only', '-z', '--no-renames', '--end-of-options', before, after, '--'],
    repoRoot,
  );
  if (!diff.ok) {
    throw new Error(`git diff failed for "${before}..${after}": ${diff.out}. Check both ref names (for example --before main --after HEAD).`);
  }
  const all = new Set<string>();
  const isAgentOutput = (p: string) => /^(runs|explores|\.ruvi)\//.test(p);
  for (const file of diff.out.split('\0')) {
    if (!file) continue;
    const rel = norm(path.relative(cwd, path.resolve(repoRoot, file)));
    if (rel && !isAgentOutput(rel) && !isAgentOutput(file)) all.add(rel);
  }
  return [...all].sort();
}

function tokensOf(relPath: string): string[] {
  return relPath
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t) && !/^\d+$/.test(t));
}

function norm(p: string): string {
  return p.split(path.sep).join('/').replace(/^\.\//, '');
}

/** Expand explicit files and directories once per path, preserving the user's order. */
export function testCandidates(inputs: string | readonly string[], cwd: string): string[] {
  const files = new Set<string>();
  for (const input of typeof inputs === 'string' ? [inputs] : inputs) {
    const resolved = path.resolve(cwd, input);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      for (const file of findTestFiles(resolved)) files.add(file);
    } else {
      // Preserve a missing explicit input so it produces a validation failure.
      files.add(resolved);
    }
  }
  return [...files];
}

/** Stable ordering, independent of the worker's default locale. */
export function compareFiles(a: string, b: string): number {
  const left = norm(a).normalize('NFC');
  const right = norm(b).normalize('NFC');
  if (left !== right) return left < right ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Pick tests that a set of changed files can affect:
 * - the test file itself changed
 * - the page or app the test targets changed
 * - a changed file name appears in the test
 * - a changed path shares words with the test
 * - a file in the test folder changed
 */
export function selectAffectedTests(
  changedFiles: string[],
  inputs: string | readonly string[],
  cwd = process.cwd(),
  options: SelectionOptions = {},
): AffectedResult {
  const tests = testCandidates(inputs, cwd);
  const changedNorm = changedFiles.map(norm);
  const changed = new Set(changedNorm.map((file) => file.normalize('NFC')));
  const envTemplate = /\{\{\s*env\.[\w.-]+\s*\}\}/;
  const dynamicModules = new Map<string, boolean>();
  const moduleUsesEnv = (file: string) => {
    if (!dynamicModules.has(file)) dynamicModules.set(file, envTemplate.test(fs.readFileSync(file, 'utf8')));
    return dynamicModules.get(file);
  };
  const out: AffectedTest[] = [];
  const skipped: Array<{ file: string; error: string }> = [];

  for (const file of tests) {
    const rel = norm(path.relative(cwd, file));
    const dependencies = new Set<string>();
    let spec;
    let text = '';
    try {
      spec = loadSpec(file, dependencies, cwd);
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      skipped.push({ file: rel, error: errorMessage(err) });
      continue;
    }
    const reasons = new Set<string>();
    let score = 0;
    const note = (reason: string, value: number) => {
      reasons.add(reason);
      score = Math.max(score, value);
    };

    if (changed.has(rel.normalize('NFC'))) note('test file changed', 100);
    for (const dependency of dependencies) {
      const moduleFile = norm(path.relative(cwd, dependency));
      if (changed.has(moduleFile.normalize('NFC'))) note(`module changed: ${moduleFile}`, 95);
    }

    const url = typeof spec.target.url === 'string' ? spec.target.url.split(/[?#]/, 1)[0] : undefined;
    if (spec.platform === 'web' && url && !/^[a-z][a-z0-9+.-]*:/i.test(url)) {
      const targetRel = norm(path.relative(cwd, path.resolve(spec.dir, url)));
      const targetDir = path.posix.dirname(targetRel);
      const pageHit =
        changed.has(targetRel.normalize('NFC')) ||
        (targetDir !== '.' && targetDir !== '' && changedNorm.some((c) => c === targetDir || c.startsWith(`${targetDir}/`)));
      if (pageHit) note(`target page changed: ${targetRel}`, 90);
    }
    const appPath = spec.target.appPath ?? spec.target.executable;
    if (typeof appPath === 'string' && appPath && !/^[a-z][a-z0-9+.-]*:/i.test(appPath)) {
      const targetRel = norm(path.relative(cwd, path.resolve(spec.dir, appPath)));
      if (changed.has(targetRel.normalize('NFC')) || changedNorm.some((c) => c.startsWith(`${targetRel}/`))) {
        note(`target app changed: ${targetRel}`, 85);
      }
    }

    const testDirRel = norm(path.relative(cwd, path.dirname(file)));
    // Match against the test content and its file name, so tests/checkout.yaml
    // is picked when src/checkout.ts changes even if the YAML body says "cart".
    const haystack = `${rel}\n${text}`.toLowerCase();
    for (const cf of changedNorm) {
      const base = path.posix.basename(cf);
      const stem = base.replace(/\.[^.]+$/, '').toLowerCase();
      if (stem.length >= 3 && !STOP_WORDS.has(stem) && haystack.includes(stem)) note(`mentions "${stem}" (changed: ${cf})`, 60);
      const ct = tokensOf(cf);
      const shared = ct.filter((t) => haystack.includes(t));
      if (shared.length >= 2 || (shared.length === 1 && shared[0].length >= 5 && ct.length <= 3)) {
        note(`path words ${shared.slice(0, 3).join(', ')} (changed: ${cf})`, 40);
      }
      if (testDirRel !== '.' && cf.startsWith(`${testDirRel}/`)) note(`file in tests folder changed: ${cf}`, 35);
    }

    // A worker with an unset variable can classify this file as invalid.
    // Keep its slot on the other workers too, even when a different resolved
    // target would normally exclude it. This only broadens sharded selections.
    if (
      options.sharded &&
      changed.size > 0 &&
      reasons.size === 0 &&
      (envTemplate.test(text) || [...dependencies].some(moduleUsesEnv))
    ) {
      note('worker-specific environment values may change validation or selection', 1);
    }
    if (reasons.size > 0) {
      out.push({ file: rel, name: spec.name, platform: spec.platform, reasons: [...reasons], score });
    }
  }
  out.sort((a, b) => b.score - a.score || compareFiles(a.file, b.file));
  return { base: '', changedFiles: changedNorm, tests: out, skipped };
}

/** Git diff + test selection in one call. */
export function affectedTests(
  baseRef: string,
  inputs: string | readonly string[],
  cwd = process.cwd(),
  options: SelectionOptions = {},
): AffectedResult {
  const result = selectAffectedTests(gitChangedFiles(baseRef, cwd), inputs, cwd, options);
  result.base = baseRef;
  return result;
}

/** Tests affected by the diff between two refs (before..after). */
export function affectedTestsBetween(
  before: string,
  after: string,
  inputs: string | readonly string[],
  cwd = process.cwd(),
  options: SelectionOptions = {},
): AffectedResult {
  const result = selectAffectedTests(gitDiffBetween(before, after, cwd), inputs, cwd, options);
  result.base = `${before}..${after}`;
  return result;
}
