import fs from 'node:fs';
import path from 'node:path';
import { createGithubIssue, githubConfig, uploadGithubEvidence, type GithubConfig } from './ci.js';
import { markdownSafe } from './security.js';
import type { BugReport, ExploreResult, Severity } from './explore.js';

/**
 * Turn explore bugs into issue-ready Markdown and JSON, and send them to
 * GitHub Issues (REST) or Linear (GraphQL). Evidence screenshots are uploaded
 * and embedded as images in the issue body. No third-party SDK is needed, so
 * the same code works with GitHub Enterprise, a custom endpoint, or a mock.
 */

export interface ExportedBug {
  id: string;
  title: string;
  severity: Severity;
  labels: string[];
  /** Markdown issue body (GitHub Issue body, and the start of a Linear description). */
  description: string;
  expected: string;
  actual: string;
  reproSteps: string[];
  confidence: BugReport['confidence'];
  reproduced?: boolean;
  caseTitle: string;
  /** Files relative to the explore folder, for example "artifacts/BUG-1.png". */
  evidence: string[];
  exploreId: string;
  exploreDir?: string;
  reportUrl?: string;
}

export interface WriteResult {
  dir: string;
  files: string[];
}

function targetText(result: ExploreResult): string {
  if (result.platform === 'web' && result.target.url) return result.target.url;
  return JSON.stringify(result.target);
}

export function bugLabels(bug: BugReport, extra: string[] = []): string[] {
  const labels = ['ruvi', 'bug', `severity:${bug.severity}`, ...extra];
  return [...new Set(labels.map((l) => l.trim()).filter(Boolean))];
}

/** Markdown body for one bug, ready to paste into a GitHub issue or Linear. */
export function renderBugBody(result: ExploreResult, bug: BugReport): string {
  const lines: string[] = [];
  lines.push(`**Severity:** ${bug.severity} · **Confidence:** ${bug.confidence}${bug.reproduced === true ? ' (reproduced on a second run)' : bug.reproduced === false ? ' (not reproduced on a second run)' : ''}`);
  lines.push('');
  lines.push(`- Case: ${markdownSafe(bug.caseTitle)}`);
  lines.push(`- App: ${markdownSafe(result.platform)} — ${markdownSafe(targetText(result))}`);
  lines.push(`- Explore: \`${result.id}\` (${result.startedAt}${result.model ? `, model ${result.model}` : ''})`);
  lines.push('');
  lines.push('### Expected');
  lines.push('');
  // Bug text can come from page content and model output: escape it before Markdown.
  lines.push(markdownSafe(bug.expected || '(not stated)'));
  lines.push('');
  lines.push('### Actual');
  lines.push('');
  lines.push(markdownSafe(bug.actual || '(not stated)'));
  lines.push('');
  lines.push('### Steps to reproduce');
  lines.push('');
  if (bug.reproSteps.length === 0) lines.push('1. (no steps recorded)');
  bug.reproSteps.forEach((s, i) => lines.push(`${i + 1}. ${markdownSafe(s)}`));
  lines.push('');
  if (bug.evidence.length > 0) {
    lines.push('### Evidence');
    lines.push('');
    for (const ev of bug.evidence) lines.push(`- \`explores/${result.id}/${ev}\``);
    lines.push('');
  }
  lines.push('---');
  lines.push('_Found by RUVI explore. Check the bug in the app before you file it._');
  lines.push('');
  return lines.join('\n');
}

export function buildBugExports(result: ExploreResult, extraLabels: string[] = [], exploreDir?: string): ExportedBug[] {
  return result.bugs.map((bug) => ({
    id: bug.id,
    title: bug.title,
    severity: bug.severity,
    labels: bugLabels(bug, extraLabels),
    description: renderBugBody(result, bug),
    expected: bug.expected,
    actual: bug.actual,
    reproSteps: bug.reproSteps,
    confidence: bug.confidence,
    reproduced: bug.reproduced,
    caseTitle: bug.caseTitle,
    evidence: bug.evidence,
    exploreId: result.id,
    exploreDir,
    reportUrl: exploreDir ? path.join(exploreDir, 'report.html') : undefined,
  }));
}

/** One Markdown file with every bug in the explore session. */
export function renderBugsMarkdown(result: ExploreResult, items: ExportedBug[]): string {
  const lines: string[] = [];
  lines.push(`# Bugs found by RUVI explore — ${result.brief}`);
  lines.push('');
  lines.push(`- Explore: \`${result.id}\``);
  lines.push(`- Platform: ${result.platform} — ${targetText(result)}`);
  lines.push(`- Started: ${result.startedAt}`);
  lines.push(`- Bugs: ${items.length}`);
  lines.push('');
  for (const item of items) {
    lines.push(`## ${item.id} — ${item.title}`);
    lines.push('');
    lines.push(item.description.trim());
    lines.push('');
    lines.push('---');
    lines.push('');
  }
  return lines.join('\n');
}

/** JSON export: one object per bug with title, description (Markdown), labels, and fields for Linear/GitHub. */
export function renderBugsJson(result: ExploreResult, items: ExportedBug[]): Record<string, unknown> {
  return {
    source: 'ruvi',
    schema: 'ruvi.bugs/v1',
    generatedAt: new Date().toISOString(),
    explore: {
      id: result.id,
      brief: result.brief,
      platform: result.platform,
      target: result.target,
      status: result.status,
      startedAt: result.startedAt,
      model: result.model ?? null,
    },
    bugs: items.map((b) => ({
      id: b.id,
      title: b.title,
      severity: b.severity,
      labels: b.labels,
      description: b.description,
      expected: b.expected,
      actual: b.actual,
      reproSteps: b.reproSteps,
      confidence: b.confidence,
      reproduced: b.reproduced ?? null,
      caseTitle: b.caseTitle,
      evidence: b.evidence,
      exploreId: b.exploreId,
    })),
  };
}

/** Write bugs.md, bugs.json, and one <BUG-ID>.md per bug into outDir. */
export function writeBugExports(result: ExploreResult, items: ExportedBug[], outDir: string, formats: { md: boolean; json: boolean }): WriteResult {
  fs.mkdirSync(outDir, { recursive: true });
  const files: string[] = [];
  if (formats.md) {
    const combined = path.join(outDir, 'bugs.md');
    fs.writeFileSync(combined, renderBugsMarkdown(result, items));
    files.push(combined);
    for (const item of items) {
      const one = path.join(outDir, `${item.id}.md`);
      fs.writeFileSync(one, `# ${item.id} — ${item.title}\n\n${item.description}`);
      files.push(one);
    }
  }
  if (formats.json) {
    const jsonFile = path.join(outDir, 'bugs.json');
    fs.writeFileSync(jsonFile, JSON.stringify(renderBugsJson(result, items), null, 2) + '\n');
    files.push(jsonFile);
  }
  return { dir: outDir, files };
}

/* ----------------------------- evidence helpers ----------------------------- */

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

/** Read a local evidence file. Returns undefined when the file is missing or not an image. */
export function readEvidence(item: ExportedBug, rel: string): { name: string; data: Buffer; contentType: string } | undefined {
  if (!item.exploreDir) return undefined;
  const file = path.resolve(item.exploreDir, rel);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return undefined;
  const contentType = MIME[path.extname(file).toLowerCase()];
  if (!contentType) return undefined;
  return { name: path.basename(file), data: fs.readFileSync(file), contentType };
}

/** Add an embedded image under the evidence path line in the issue body. */
export function embedEvidence(body: string, item: ExportedBug, rel: string, url: string): string {
  const line = `- \`explores/${item.exploreId}/${rel}\``;
  const img = `${line}\n  ![${item.id} evidence](${url})`;
  return body.includes(line) ? body.replace(line, img) : `${body}\n![${item.id} evidence](${url})\n`;
}

/* ------------------------------- GitHub Issues ------------------------------- */

export interface IssueOutcome {
  id: string;
  title: string;
  ok: boolean;
  url?: string;
  number?: number;
  identifier?: string;
  error?: string;
  /** Evidence images uploaded and embedded in the issue body. */
  uploaded?: number;
  warnings?: string[];
}

export interface IssueCreateOptions {
  dryRun?: boolean;
  /** Upload evidence screenshots and embed them as images (default true). */
  uploadEvidence?: boolean;
  cfg?: GithubConfig;
}

/** Payload sent to POST /repos/{repo}/issues. Exported so --dry-run can show it. */
export function githubIssuePayload(item: ExportedBug): { title: string; body: string; labels: string[] } {
  return { title: item.title, body: item.description, labels: item.labels };
}

/** Branch that receives evidence screenshots, one per explore session. */
export function evidenceBranch(exploreId: string): string {
  return `ruvi/evidence/${exploreId}`;
}

export async function createGithubIssues(items: ExportedBug[], opts: IssueCreateOptions = {}): Promise<IssueOutcome[]> {
  if (opts.dryRun) {
    return items.map((item) => ({ id: item.id, title: item.title, ok: true, uploaded: opts.uploadEvidence === false ? 0 : item.evidence.length }));
  }
  const cfg = opts.cfg ?? githubConfig();
  const upload = opts.uploadEvidence !== false;
  const out: IssueOutcome[] = [];
  for (const item of items) {
    let body = item.description;
    let uploaded = 0;
    const warnings: string[] = [];
    if (upload && item.evidence.length > 0) {
      const branch = evidenceBranch(item.exploreId);
      for (const rel of item.evidence) {
        const ev = readEvidence(item, rel);
        if (!ev) {
          warnings.push(`${rel}: file not found or not an image (kept as a path)`);
          continue;
        }
        try {
          const up = await uploadGithubEvidence(cfg, {
            path: `.ruvi/evidence/${item.exploreId}/${ev.name}`,
            data: ev.data,
            message: `Add RUVI evidence for ${item.id} (${ev.name})`,
            branch,
          });
          body = embedEvidence(body, item, rel, up.url);
          uploaded++;
          if (up.publicRepo && !warnings.includes('evidence images are in a public repository; anyone can see them')) {
            warnings.push('evidence images are in a public repository; anyone can see them');
          }
        } catch (err) {
          warnings.push(`${rel}: ${(err as Error).message} (kept as a path)`);
        }
      }
    }
    try {
      const created = await createGithubIssue({ title: item.title, body, labels: item.labels }, cfg);
      out.push({ id: item.id, title: item.title, ok: true, url: created.url, number: created.number, uploaded, warnings });
    } catch (err) {
      out.push({ id: item.id, title: item.title, ok: false, error: (err as Error).message, uploaded, warnings });
    }
  }
  return out;
}

/* ---------------------------------- Linear ---------------------------------- */

export interface LinearConfig {
  apiKey: string;
  teamId: string;
  apiUrl: string;
}

/** Read Linear settings from the environment (LINEAR_* or RUVI_LINEAR_*). */
export function linearConfig(): LinearConfig {
  const apiKey = (process.env.RUVI_LINEAR_API_KEY || process.env.LINEAR_API_KEY || '').trim();
  const teamId = (process.env.RUVI_LINEAR_TEAM_ID || process.env.LINEAR_TEAM_ID || '').trim();
  const apiUrl = (process.env.RUVI_LINEAR_API_URL || 'https://api.linear.app/graphql').replace(/\/+$/, '');
  if (!apiKey) throw new Error('Linear API key is missing. Set LINEAR_API_KEY (or RUVI_LINEAR_API_KEY) in the environment.');
  if (!teamId) throw new Error('Linear team id is missing. Set LINEAR_TEAM_ID (or RUVI_LINEAR_TEAM_ID) in the environment.');
  return { apiKey, teamId, apiUrl };
}

/** Linear priority numbers: 1 urgent, 2 high, 3 medium, 4 low. */
export const LINEAR_PRIORITY: Record<Severity, number> = { critical: 1, high: 2, medium: 3, low: 4 };

export const LINEAR_ISSUE_MUTATION =
  'mutation IssueCreate($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier url title } } }';

export const LINEAR_TEAM_LABELS_QUERY =
  'query TeamLabels($teamId: String!) { team(id: $teamId) { labels(first: 250) { nodes { id name } } } }';

export const LINEAR_CREATE_LABEL_MUTATION =
  'mutation IssueLabelCreate($input: IssueLabelCreateInput!) { issueLabelCreate(input: $input) { success issueLabel { id name } } }';

export const LINEAR_FILE_UPLOAD_MUTATION =
  'mutation FileUpload($contentType: String!, $filename: String!, $size: Int!) { fileUpload(contentType: $contentType, filename: $filename, size: $size) { success uploadFile { uploadUrl assetUrl headers { key value } } } }';

interface LinearGraphqlData {
  [key: string]: unknown;
  errors?: Array<{ message?: string }>;
}

async function linearGraphql(cfg: LinearConfig, query: string, variables: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch(cfg.apiUrl, {
    method: 'POST',
    headers: { Authorization: cfg.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let data: LinearGraphqlData = {};
  try {
    data = text ? (JSON.parse(text) as LinearGraphqlData) : {};
  } catch {
    data = {};
  }
  if (!res.ok) {
    const msg = data.errors?.[0]?.message || text.slice(0, 200);
    throw new Error(`Linear answered HTTP ${res.status}${msg ? ` — ${msg}` : ''}. Check LINEAR_API_KEY and LINEAR_TEAM_ID.`);
  }
  if (data.errors && data.errors.length > 0) {
    throw new Error(`Linear error: ${data.errors[0]?.message ?? 'unknown error'}`);
  }
  return data;
}

/** Variables sent to Linear issueCreate. Exported so --dry-run can show it. */
export function linearIssueVariables(
  cfg: Pick<LinearConfig, 'teamId'>,
  item: ExportedBug,
  labelIds?: string[],
): { input: { teamId: string; title: string; description: string; priority: number; labelIds?: string[] } } {
  const input: { teamId: string; title: string; description: string; priority: number; labelIds?: string[] } = {
    teamId: cfg.teamId,
    title: item.title,
    description: item.description,
    priority: LINEAR_PRIORITY[item.severity],
  };
  if (labelIds && labelIds.length > 0) input.labelIds = labelIds;
  return { input };
}

/**
 * Find (or create) a Linear label id for each label name. Existing labels are
 * matched by name, ignoring case. Missing labels are created in the team.
 * Returns the id map and any warnings; never throws for label problems.
 */
export async function ensureLinearLabels(
  cfg: LinearConfig,
  names: string[],
): Promise<{ ids: Map<string, string>; warnings: string[] }> {
  const ids = new Map<string, string>();
  const warnings: string[] = [];
  const wanted = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  if (wanted.length === 0) return { ids, warnings };
  try {
    const data = await linearGraphql(cfg, LINEAR_TEAM_LABELS_QUERY, { teamId: cfg.teamId });
    const team = data.data as { team?: { labels?: { nodes?: Array<{ id?: string; name?: string }> } } } | undefined;
    const existing = team?.team?.labels?.nodes ?? [];
    for (const node of existing) {
      if (node.id && node.name) ids.set(node.name.toLowerCase(), node.id);
    }
    for (const name of wanted) {
      if (ids.has(name.toLowerCase())) continue;
      try {
        const created = await linearGraphql(cfg, LINEAR_CREATE_LABEL_MUTATION, { input: { teamId: cfg.teamId, name } });
        const res = created.data as { issueLabelCreate?: { success?: boolean; issueLabel?: { id?: string } } } | undefined;
        if (res?.issueLabelCreate?.success && res.issueLabelCreate.issueLabel?.id) {
          ids.set(name.toLowerCase(), res.issueLabelCreate.issueLabel.id);
        } else {
          warnings.push(`could not create Linear label "${name}"`);
        }
      } catch (err) {
        warnings.push(`could not create Linear label "${name}": ${(err as Error).message}`);
      }
    }
  } catch (err) {
    warnings.push(`could not read Linear labels: ${(err as Error).message}`);
  }
  return { ids, warnings };
}

function linearLabelIds(ids: Map<string, string>, labels: string[]): string[] {
  const out: string[] = [];
  for (const l of labels) {
    const id = ids.get(l.toLowerCase());
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** Upload one file to Linear (fileUpload mutation, then PUT the bytes to the signed URL). Returns the asset URL. */
export async function uploadLinearFile(
  cfg: LinearConfig,
  file: { name: string; data: Buffer; contentType: string },
): Promise<{ assetUrl: string }> {
  const data = await linearGraphql(cfg, LINEAR_FILE_UPLOAD_MUTATION, {
    contentType: file.contentType,
    filename: file.name,
    size: file.data.length,
  });
  const res = data.data as
    | { fileUpload?: { success?: boolean; uploadFile?: { uploadUrl?: string; assetUrl?: string; headers?: Array<{ key?: string; value?: string }> } } }
    | undefined;
  const up = res?.fileUpload?.uploadFile;
  if (!res?.fileUpload?.success || !up?.uploadUrl || !up.assetUrl) throw new Error('Linear did not return an upload URL.');
  const headers: Record<string, string> = {};
  for (const h of up.headers ?? []) {
    if (h.key && h.value !== undefined) headers[h.key] = h.value;
  }
  if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = file.contentType;
  const put = await fetch(up.uploadUrl, {
    method: 'PUT',
    headers,
    body: new Uint8Array(file.data),
    signal: AbortSignal.timeout(30_000),
  });
  if (!put.ok) throw new Error(`Linear file upload failed: HTTP ${put.status}`);
  return { assetUrl: up.assetUrl };
}

export interface LinearCreateOptions {
  dryRun?: boolean;
  /** Upload evidence screenshots and embed them as images (default true). */
  uploadEvidence?: boolean;
  cfg?: LinearConfig;
}

export async function createLinearIssues(items: ExportedBug[], opts: LinearCreateOptions = {}): Promise<IssueOutcome[]> {
  const upload = opts.uploadEvidence !== false;
  if (opts.dryRun) {
    return items.map((item) => ({ id: item.id, title: item.title, ok: true, uploaded: upload ? item.evidence.length : 0 }));
  }
  const cfg = opts.cfg ?? linearConfig();
  const labelInfo = await ensureLinearLabels(cfg, items.flatMap((item) => item.labels));
  const out: IssueOutcome[] = [];
  for (const item of items) {
    let description = item.description;
    let uploaded = 0;
    const warnings: string[] = [];
    if (upload && item.evidence.length > 0) {
      for (const rel of item.evidence) {
        const ev = readEvidence(item, rel);
        if (!ev) {
          warnings.push(`${rel}: file not found or not an image (kept as a path)`);
          continue;
        }
        try {
          const up = await uploadLinearFile(cfg, ev);
          description = embedEvidence(description, item, rel, up.assetUrl);
          uploaded++;
        } catch (err) {
          warnings.push(`${rel}: ${(err as Error).message} (kept as a path)`);
        }
      }
    }
    const labelIds = linearLabelIds(labelInfo.ids, item.labels);
    if (labelIds.length < item.labels.length) {
      for (const l of item.labels) {
        if (!labelInfo.ids.has(l.toLowerCase())) warnings.push(`label "${l}" was not set`);
      }
    }
    const vars = linearIssueVariables(cfg, { ...item, description }, labelIds);
    try {
      const data = await linearGraphql(cfg, LINEAR_ISSUE_MUTATION, vars);
      const res = data.data as { issueCreate?: { success?: boolean; issue?: { id?: string; identifier?: string; url?: string } } } | undefined;
      const issue = res?.issueCreate?.issue;
      if (!res?.issueCreate?.success || !issue) throw new Error('Linear did not create the issue.');
      out.push({ id: item.id, title: item.title, ok: true, url: issue.url, identifier: issue.identifier, uploaded, warnings });
    } catch (err) {
      out.push({ id: item.id, title: item.title, ok: false, error: (err as Error).message, uploaded, warnings });
    }
  }
  return out;
}
