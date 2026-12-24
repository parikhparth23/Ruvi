import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { isInside } from './security.js';
import type { TestSpec } from './types.js';

export interface VisualContext {
  spec: TestSpec;
  cwd: string;
  runDir: string;
  stepIndex: number;
  dryRun?: boolean;
  updateBaselines?: boolean;
  /** Fail instead of saving a baseline when none exists yet. */
  requireBaselines?: boolean;
}

export interface VisualResult {
  status: 'baseline-created' | 'match' | 'mismatch' | 'missing';
  /** Percent of pixels that differ (0-100). */
  diffPercent: number;
  mismatchedPixels: number;
  totalPixels: number;
  baselineRel: string;
  /** Path relative to the run folder, for example "artifacts/step-02-diff.png". */
  diffRel?: string;
  detail: string;
}

/** Stable id for a test file (its path relative to the project folder), so baselines survive a clone to another folder. */
export function visualKey(specFile: string, cwd = process.cwd()): string {
  const abs = path.resolve(specFile);
  const rel = path.relative(path.resolve(cwd), abs);
  const key = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : abs;
  return crypto.createHash('sha1').update(key).digest('hex').slice(0, 12);
}

function slugName(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  // Keep the old path for ordinary names. Non-Latin names used to share screen.png.
  return s || 'screen-' + crypto.createHash('sha256').update(name).digest('hex').slice(0, 12);
}

/** Baseline image path: visual-baselines/<test key>/<screen name>.png (not ignored by git, so baselines travel with the repo). */
export function baselineFile(specFile: string, name: string, cwd: string): string {
  return path.join(cwd, 'visual-baselines', visualKey(specFile, cwd), `${slugName(name)}.png`);
}

/**
 * Compare a screenshot to its baseline.
 * - No baseline yet (or updateBaselines): save the screenshot as the new baseline.
 * - Same size: pixel diff with pixelmatch; write a diff image when pixels differ.
 * - Different size: 100% mismatch, with the new screenshot saved as the diff.
 */
export function compareVisual(ctx: VisualContext, name: string, thresholdPercent: number, actual: Buffer): VisualResult {
  const baseFile = baselineFile(ctx.spec.file, name, ctx.cwd);
  const baselineRel = path.relative(ctx.cwd, baseFile).split(path.sep).join('/');
  const actualPng = PNG.sync.read(actual);
  const totalPixels = actualPng.width * actualPng.height;

  if (!fs.existsSync(baseFile) && ctx.requireBaselines && !ctx.updateBaselines) {
    return {
      status: 'missing',
      diffPercent: 0,
      mismatchedPixels: 0,
      totalPixels,
      baselineRel,
      detail: `no baseline yet: ${baselineRel}`,
    };
  }

  if (!fs.existsSync(baseFile) || ctx.updateBaselines) {
    const existed = fs.existsSync(baseFile);
    fs.mkdirSync(path.dirname(baseFile), { recursive: true });
    fs.writeFileSync(baseFile, actual);
    return {
      status: 'baseline-created',
      diffPercent: 0,
      mismatchedPixels: 0,
      totalPixels,
      baselineRel,
      detail: `${ctx.updateBaselines && existed ? 'baseline updated' : 'baseline saved'}: ${baselineRel} (${actualPng.width}x${actualPng.height})`,
    };
  }

  const baseline = PNG.sync.read(fs.readFileSync(baseFile));
  const diffRel = `artifacts/step-${String(ctx.stepIndex).padStart(2, '0')}-diff.png`;
  const diffFile = path.join(ctx.runDir, diffRel);

  if (baseline.width !== actualPng.width || baseline.height !== actualPng.height) {
    fs.writeFileSync(diffFile, actual);
    return {
      status: 'mismatch',
      diffPercent: 100,
      mismatchedPixels: totalPixels,
      totalPixels,
      baselineRel,
      diffRel,
      detail: `screen size changed: baseline ${baseline.width}x${baseline.height}, now ${actualPng.width}x${actualPng.height} (100% differ, allowed ${thresholdPercent}%)`,
    };
  }

  const diff = new PNG({ width: actualPng.width, height: actualPng.height });
  const mismatched = pixelmatch(baseline.data, actualPng.data, diff.data, actualPng.width, actualPng.height, {
    threshold: 0.12,
    includeAA: false,
  });
  const pct = totalPixels === 0 ? 0 : (mismatched / totalPixels) * 100;
  const rounded = Math.round(pct * 1000) / 1000;

  if (pct > thresholdPercent) {
    fs.writeFileSync(diffFile, PNG.sync.write(diff));
    return {
      status: 'mismatch',
      diffPercent: rounded,
      mismatchedPixels: mismatched,
      totalPixels,
      baselineRel,
      diffRel,
      detail: `${rounded}% of pixels differ (allowed ${thresholdPercent}%) — baseline: ${baselineRel}`,
    };
  }

  fs.rmSync(diffFile, { force: true });
  return {
    status: 'match',
    diffPercent: rounded,
    mismatchedPixels: mismatched,
    totalPixels,
    baselineRel,
    detail: `visual match: ${rounded}% of pixels differ (allowed ${thresholdPercent}%)`,
  };
}

export interface PendingVisual {
  id: string;
  specFile: string;
  name: string;
  baseline: string;
  actual: string;
  diffPercent?: number;
  detail?: string;
  runId?: string;
  createdAt: string;
  /** SHA-256 of the reviewed screenshot bytes and its visible metadata. */
  sha256: string;
}

type PendingVisualCore = Omit<PendingVisual, 'sha256'>;

function pendingRoot(cwd: string): string {
  return path.join(cwd, '.ruvi', 'visual-pending');
}

function pendingIdFor(specFile: string, name: string, cwd: string): string {
  return `${visualKey(specFile, cwd)}-${slugName(name)}`;
}

function cleanPendingCore(raw: Partial<PendingVisual>): PendingVisualCore | undefined {
  if (
    !raw ||
    typeof raw.id !== 'string' ||
    typeof raw.specFile !== 'string' ||
    typeof raw.name !== 'string' ||
    typeof raw.baseline !== 'string' ||
    typeof raw.actual !== 'string' ||
    typeof raw.createdAt !== 'string'
  ) {
    return undefined;
  }
  return {
    id: raw.id,
    specFile: raw.specFile,
    name: raw.name,
    baseline: raw.baseline,
    actual: raw.actual,
    ...(typeof raw.diffPercent === 'number' ? { diffPercent: raw.diffPercent } : {}),
    ...(typeof raw.detail === 'string' ? { detail: raw.detail } : {}),
    ...(typeof raw.runId === 'string' ? { runId: raw.runId } : {}),
    createdAt: raw.createdAt,
  };
}

function pendingDigest(core: PendingVisualCore, bytes: Buffer): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(core))
    .update('\n')
    .update(bytes)
    .digest('hex');
}

/** Save a mismatched screenshot as a pending candidate for baseline approval. */
export function savePendingVisual(
  ctx: VisualContext,
  name: string,
  actual: Buffer,
  res: Pick<VisualResult, 'diffPercent' | 'detail'>,
): { id: string; actualRel: string; sha256: string } {
  const id = pendingIdFor(ctx.spec.file, name, ctx.cwd);
  const dir = path.join(pendingRoot(ctx.cwd), id);
  fs.mkdirSync(dir, { recursive: true });
  const png = path.join(dir, 'candidate.png');
  fs.writeFileSync(png, actual);
  const specRel = path.relative(path.resolve(ctx.cwd), path.resolve(ctx.spec.file)).split(path.sep).join('/');
  const actualRel = path.relative(path.resolve(ctx.cwd), png).split(path.sep).join('/');
  const core: PendingVisualCore = {
    id,
    specFile: specRel,
    name,
    baseline: baselineRelSafe(ctx, name),
    actual: actualRel,
    diffPercent: res.diffPercent,
    detail: res.detail,
    runId: path.basename(ctx.runDir),
    createdAt: new Date().toISOString(),
  };
  const sha256 = pendingDigest(core, actual);
  const meta: PendingVisual = { ...core, sha256 };
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
  return { id, actualRel, sha256 };
}

function baselineRelSafe(ctx: VisualContext, name: string): string {
  return path.relative(path.resolve(ctx.cwd), baselineFile(ctx.spec.file, name, ctx.cwd)).split(path.sep).join('/');
}

/** List pending visual baseline candidates, newest first. */
export function listPendingVisuals(cwd = process.cwd()): PendingVisual[] {
  const root = pendingRoot(cwd);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: PendingVisual[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(root, entry.name, 'meta.json'), 'utf8')) as Partial<PendingVisual>;
      const core = cleanPendingCore(meta);
      if (!core || core.id !== entry.name) continue;
      const image = path.join(root, entry.name, 'candidate.png');
      if (!fs.existsSync(image)) continue;
      const digest = pendingDigest(core, fs.readFileSync(image));
      // Hide entries whose image or metadata changed after they were saved.
      if (typeof meta.sha256 === 'string' && meta.sha256 !== digest) continue;
      out.push({ ...core, sha256: digest });
    } catch {
      // skip broken entries
    }
  }
  return out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function safePendingId(cwd: string, id: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(id) && !id.includes('..');
}

export function pendingVisualImagePath(cwd: string, id: string): string | undefined {
  if (!safePendingId(cwd, id)) return undefined;
  const dir = path.join(pendingRoot(cwd), id);
  const file = path.join(dir, 'candidate.png');
  if (!fs.existsSync(file)) return undefined;
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) as Partial<PendingVisual>;
    const core = cleanPendingCore(meta);
    if (!core || core.id !== id) return undefined;
    const digest = pendingDigest(core, fs.readFileSync(file));
    if (typeof meta.sha256 === 'string' && meta.sha256 !== digest) return undefined;
    return file;
  } catch {
    return undefined;
  }
}

/** Approve the exact candidate the reviewer saw: copy it onto the visual baseline and remove the pending entry. */
export function approvePendingVisual(cwd: string, id: string, expectedSha256: string): PendingVisual {
  if (!safePendingId(cwd, id)) throw new Error('Invalid pending visual id.');
  if (typeof expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(expectedSha256)) {
    throw new Error('A visual review hash is required. Refresh the pending list and approve the screenshot you reviewed.');
  }
  const dir = path.join(pendingRoot(cwd), id);
  const metaFile = path.join(dir, 'meta.json');
  if (!fs.existsSync(metaFile)) throw new Error(`Pending visual not found: ${id}`);
  const raw = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as Partial<PendingVisual>;
  const core = cleanPendingCore(raw);
  if (!core || core.id !== id) throw new Error(`Pending visual not found: ${id}`);
  const image = path.join(dir, 'candidate.png');
  if (!fs.existsSync(image)) throw new Error(`Pending visual image not found: ${id}`);
  // Read once, verify the bytes, then write those same bytes to avoid a swap race.
  const bytes = fs.readFileSync(image);
  const digest = pendingDigest(core, bytes);
  if (expectedSha256.toLowerCase() !== digest || (typeof raw.sha256 === 'string' && raw.sha256 !== digest)) {
    throw new Error('Pending visual changed since review. Refresh the list and review the new screenshot.');
  }
  const specAbs = path.resolve(cwd, core.specFile);
  const target = baselineFile(specAbs, core.name, cwd);
  if (!isInside(cwd, target)) throw new Error('Baseline target is outside the project.');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
  fs.rmSync(dir, { recursive: true, force: true });
  return { ...core, sha256: digest };
}

/** Reject a pending candidate and delete its temporary image. */
export function rejectPendingVisual(cwd: string, id: string): PendingVisual {
  if (!safePendingId(cwd, id)) throw new Error('Invalid pending visual id.');
  const dir = path.join(pendingRoot(cwd), id);
  const metaFile = path.join(dir, 'meta.json');
  if (!fs.existsSync(metaFile)) throw new Error(`Pending visual not found: ${id}`);
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as PendingVisual;
  fs.rmSync(dir, { recursive: true, force: true });
  return meta;
}
