import fs from 'node:fs';
import path from 'node:path';
import type { ExploreResult } from './explore.js';
import type { RunResult } from './types.js';

/**
 * Screenshot gallery data: every screenshot saved by test runs and explore
 * sessions (step screenshots, visual diffs, bug evidence, and extra images
 * in the artifacts folders), newest first.
 */

export type GalleryKind = 'run' | 'explore';

export interface GalleryItem {
  kind: GalleryKind;
  /** Run id or explore id. */
  sourceId: string;
  /** Test name (run) or brief (explore). */
  name: string;
  platform: string;
  /** passed, failed, skipped, or bug. */
  status: string;
  startedAt: string;
  /** URL served by ruvi serve, for example /runs/<id>/artifacts/step-01.png. */
  url: string;
  label: string;
  reportUrl: string;
}

const IMAGE = /\.(png|jpe?g|webp)$/i;

function artifactImages(dir: string): string[] {
  const artifacts = path.join(dir, 'artifacts');
  if (!fs.existsSync(artifacts)) return [];
  try {
    return fs
      .readdirSync(artifacts, { withFileTypes: true })
      .filter((e) => e.isFile() && IMAGE.test(e.name))
      .map((e) => `artifacts/${e.name}`)
      .sort();
  } catch {
    return [];
  }
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

export function listGallery(cwd = process.cwd()): GalleryItem[] {
  const items: GalleryItem[] = [];
  const runsRoot = path.join(cwd, 'runs');
  const exploresRoot = path.join(cwd, 'explores');

  if (fs.existsSync(runsRoot)) {
    for (const entry of fs.readdirSync(runsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const runDir = path.join(runsRoot, entry.name);
      const run = readJson<RunResult>(path.join(runDir, 'result.json'));
      if (!run) continue;
      const reportUrl = `/runs/${encodeURIComponent(run.id)}/report.html`;
      const seen = new Set<string>();
      for (const step of run.steps ?? []) {
        if (step.screenshot) {
          seen.add(step.screenshot);
          items.push({
            kind: 'run',
            sourceId: run.id,
            name: run.name,
            platform: run.platform,
            status: step.status,
            startedAt: run.startedAt,
            url: `/runs/${encodeURIComponent(run.id)}/${step.screenshot}`,
            label: `Step ${step.index}: ${step.title}`,
            reportUrl,
          });
        }
        if (step.diff) {
          seen.add(step.diff);
          items.push({
            kind: 'run',
            sourceId: run.id,
            name: run.name,
            platform: run.platform,
            status: step.status,
            startedAt: run.startedAt,
            url: `/runs/${encodeURIComponent(run.id)}/${step.diff}`,
            label: `Step ${step.index}: visual diff (${step.title})`,
            reportUrl,
          });
        }
      }
      for (const rel of artifactImages(runDir)) {
        if (seen.has(rel)) continue;
        items.push({
          kind: 'run',
          sourceId: run.id,
          name: run.name,
          platform: run.platform,
          status: run.status,
          startedAt: run.startedAt,
          url: `/runs/${encodeURIComponent(run.id)}/${rel}`,
          label: path.basename(rel),
          reportUrl,
        });
      }
    }
  }

  if (fs.existsSync(exploresRoot)) {
    for (const entry of fs.readdirSync(exploresRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const exploreDir = path.join(exploresRoot, entry.name);
      const result = readJson<ExploreResult>(path.join(exploreDir, 'result.json'));
      if (!result) continue;
      const reportUrl = `/explores/${encodeURIComponent(result.id)}/report.html`;
      const seen = new Set<string>();
      const add = (rel: string, label: string, status: string) => {
        if (seen.has(rel)) return;
        seen.add(rel);
        items.push({
          kind: 'explore',
          sourceId: result.id,
          name: result.brief,
          platform: result.platform,
          status,
          startedAt: result.startedAt,
          url: `/explores/${encodeURIComponent(result.id)}/${rel}`,
          label,
          reportUrl,
        });
      };
      (result.cases ?? []).forEach((c, ci) => {
        (c.steps ?? []).forEach((s, si) => {
          if (s.screenshot) add(s.screenshot, `Case ${ci + 1}, step ${si + 1}: ${s.title}`, s.status);
        });
      });
      for (const bug of result.bugs ?? []) {
        for (const ev of bug.evidence ?? []) add(ev, `${bug.id}: ${bug.title} (evidence)`, 'bug');
      }
      for (const rel of artifactImages(exploreDir)) add(rel, path.basename(rel), result.status);
    }
  }

  return items.sort((a, b) => {
    const t = String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? ''));
    return t !== 0 ? t : a.url.localeCompare(b.url);
  });
}
