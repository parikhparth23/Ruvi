import fs from 'node:fs';
import { errorMessage } from '../drivers/util.js';
import { markdownSafe, stripControl } from './security.js';
import type { RunResult } from './types.js';

/**
 * CI helpers: Slack webhook messages and GitHub pull request comments /
 * draft pull requests. Everything goes through plain HTTPS calls, so it works
 * with GitHub.com, GitHub Enterprise (GITHUB_API_URL), and a mock server in tests.
 */

export interface SlackResult {
  ok: boolean;
  error?: string;
}

/** Post a message to a Slack incoming webhook. Never throws. */
export async function postSlack(webhook: string | undefined, text: string): Promise<SlackResult> {
  const url = (webhook ?? '').trim();
  if (!url) return { ok: false, error: 'No Slack webhook URL. Use --slack <url> or set RUVI_SLACK_WEBHOOK.' };
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { ok: false, error: `Slack answered HTTP ${res.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/** One-line Slack summary of a test run. */
export function slackRunText(results: RunResult[], extra: { quarantinedFailures?: number; skippedQuarantined?: string[]; note?: string } = {}): string {
  const passed = results.filter((r) => r.status === 'passed').length;
  const failed = results.filter((r) => r.status !== 'passed').length;
  const totalMs = results.reduce((n, r) => n + r.durationMs, 0);
  const head = `RUVI: ${passed} passed, ${failed} failed (${(totalMs / 1000).toFixed(1)}s)${extra.skippedQuarantined && extra.skippedQuarantined.length > 0 ? `, ${extra.skippedQuarantined.length} quarantined skipped` : ''}${extra.quarantinedFailures ? `, ${extra.quarantinedFailures} quarantined failed (ignored)` : ''}`;
  const lines = [stripControl(head)];
  for (const r of results) {
    if (r.status !== 'passed') lines.push(stripControl(`FAIL ${r.name} (${r.file})`));
  }
  if (extra.note) lines.push(stripControl(extra.note));
  return lines.join('\n');
}

export interface GithubConfig {
  token: string;
  repo: string;
  apiUrl: string;
  pr?: number;
}

/** Read GitHub settings from the environment (GitHub Actions sets repository and ref for you). */
export function githubConfig(pr?: number): GithubConfig {
  const token = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
  const repo = (process.env.GITHUB_REPOSITORY || '').trim();
  const apiUrl = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
  let prNumber = pr;
  if (!prNumber) {
    const m = (process.env.GITHUB_REF ?? '').match(/^refs\/pull\/(\d+)\//);
    if (m) prNumber = Number(m[1]);
  }
  if (!prNumber && process.env.GITHUB_EVENT_PATH) {
    try {
      const ev = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')) as {
        pull_request?: { number?: number };
        issue?: { number?: number };
      };
      prNumber = ev.pull_request?.number ?? ev.issue?.number;
    } catch {
      // not a pull request event
    }
  }
  if (!token) throw new Error('GitHub token is missing. Set GITHUB_TOKEN (or GH_TOKEN) in the environment.');
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error('GitHub repository is missing. Set GITHUB_REPOSITORY=owner/repo (GitHub Actions sets it automatically).');
  }
  return { token, repo, apiUrl, pr: prNumber };
}

async function gh(cfg: GithubConfig, method: string, pathname: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`${cfg.apiUrl}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'ruvi',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = {};
  }
  if (!res.ok) {
    const msg = typeof data.message === 'string' ? data.message : text.slice(0, 200);
    throw new Error(`GitHub ${method} ${pathname} failed: HTTP ${res.status}${msg ? ` — ${msg}` : ''}`);
  }
  return data;
}

/** Markdown summary for a pull request comment. */
export function buildPrComment(results: RunResult[], extra: { quarantinedFailures?: number; skippedQuarantined?: string[] } = {}): string {
  const passed = results.filter((r) => r.status === 'passed').length;
  const failed = results.length - passed;
  const lines: string[] = [];
  lines.push('## RUVI test run');
  lines.push('');
  lines.push(`**${passed} passed, ${failed} failed**`);
  lines.push('');
  lines.push('| Test | Platform | Result | Time |');
  lines.push('| --- | --- | --- | --- |');
  for (const r of results) {
    const badge = r.status === 'passed' ? 'passed' : 'failed';
    lines.push(`| ${markdownSafe(r.name)} | ${markdownSafe(r.platform)} | ${badge} | ${r.durationMs} ms |`);
  }
  if (results.some((r) => r.status !== 'passed')) {
    lines.push('');
    lines.push('### Failed tests');
    lines.push('');
    for (const r of results.filter((x) => x.status !== 'passed')) {
      const bad = r.steps.find((s) => s.status === 'failed');
      const note = bad
        ? `${markdownSafe(bad.title)} — ${markdownSafe((bad.error ?? '').split('\n')[0].slice(0, 200))}`
        : markdownSafe(r.error ?? 'failed');
      lines.push(`- **${markdownSafe(r.name)}** (\`${markdownSafe(r.file)}\`): ${note}`);
    }
  }
  if (extra.skippedQuarantined && extra.skippedQuarantined.length > 0) {
    lines.push('');
    lines.push(`Quarantined and skipped: ${extra.skippedQuarantined.map((f) => `\`${f}\``).join(', ')}`);
  }
  if (extra.quarantinedFailures) {
    lines.push('');
    lines.push(`Quarantined failures (ignored for this check): ${extra.quarantinedFailures}`);
  }
  lines.push('');
  lines.push('<sub>Generated by RUVI</sub>');
  return lines.join('\n');
}

/** Post a comment on a pull request. Returns the comment URL. */
export async function postPrComment(markdown: string, opts: { pr?: number; cfg?: GithubConfig } = {}): Promise<{ url: string; pr: number }> {
  const cfg = opts.cfg ?? githubConfig(opts.pr);
  const pr = opts.pr ?? cfg.pr;
  if (!pr) throw new Error('No pull request number. Use --pr N, or run in a pull_request event where GITHUB_REF has refs/pull/N/.');
  const data = await gh(cfg, 'POST', `/repos/${cfg.repo}/issues/${pr}/comments`, { body: markdown });
  return { url: String(data.html_url ?? ''), pr };
}

export interface DraftPrOptions {
  branch: string;
  title: string;
  body: string;
  files: Array<{ path: string; content: string }>;
  base?: string;
}

/** Create a GitHub issue. Returns its URL and number. */
export async function createGithubIssue(issue: { title: string; body: string; labels?: string[] }, cfg?: GithubConfig): Promise<{ url: string; number: number }> {
  const c = cfg ?? githubConfig();
  const data = await gh(c, 'POST', `/repos/${c.repo}/issues`, { title: issue.title, body: issue.body, labels: issue.labels ?? [] });
  return { url: String(data.html_url ?? ''), number: Number(data.number ?? 0) };
}

/**
 * Upload an evidence screenshot to a branch of the repository through the GitHub API.
 * The branch is created from the default branch when it does not exist yet.
 * Returns the download URL that renders the image inside an issue body.
 */
export async function uploadGithubEvidence(
  cfg: GithubConfig,
  file: { path: string; data: Buffer; message: string; branch: string },
): Promise<{ path: string; branch: string; url: string; publicRepo: boolean }> {
  const repoInfo = await gh(cfg, 'GET', `/repos/${cfg.repo}`);
  if (repoInfo.private === true) {
    // GitHub download URLs for private files need authentication and can carry
    // an access token. Never embed such a URL in an issue.
    throw new Error(
      `evidence upload is off for the private repository ${cfg.repo} (the image URL would need a token). Use --no-upload-evidence.`,
    );
  }
  const publicRepo = repoInfo.private === false;
  const base = String(repoInfo.default_branch ?? 'main');
  let exists = true;
  try {
    const ref = await gh(cfg, 'GET', `/repos/${cfg.repo}/git/ref/heads/${encodeURIComponent(file.branch)}`);
    if (!ref.object) exists = false;
  } catch {
    exists = false;
  }
  if (!exists) {
    const baseRef = await gh(cfg, 'GET', `/repos/${cfg.repo}/git/ref/heads/${encodeURIComponent(base)}`);
    const sha = (baseRef.object as { sha?: string } | undefined)?.sha;
    if (!sha) throw new Error(`Cannot read the "${base}" branch on GitHub.`);
    await gh(cfg, 'POST', `/repos/${cfg.repo}/git/refs`, { ref: `refs/heads/${file.branch}`, sha });
  }
  const data = await gh(
    cfg,
    'PUT',
    `/repos/${cfg.repo}/contents/${file.path.split('/').map(encodeURIComponent).join('/')}`,
    { message: file.message, content: file.data.toString('base64'), branch: file.branch },
  );
  const content = data.content as { download_url?: string; html_url?: string } | undefined;
  let url = String(content?.download_url ?? content?.html_url ?? '');
  if (!url) throw new Error('GitHub did not return a download URL for the evidence file.');
  // Strip any token-like query parameter before the URL goes into an issue body.
  try {
    const parsed = new URL(url);
    for (const key of [...parsed.searchParams.keys()]) {
      if (/token|key|sig|auth/i.test(key)) parsed.searchParams.delete(key);
    }
    url = parsed.toString();
  } catch {
    // keep the URL as returned
  }
  return { path: file.path, branch: file.branch, url, publicRepo };
}

/** Create a branch, commit files through the GitHub API, and open a draft pull request. */
export async function openDraftPr(opts: DraftPrOptions): Promise<{ url: string; number: number; branch: string; files: string[] }> {
  const cfg = githubConfig();
  const repoInfo = await gh(cfg, 'GET', `/repos/${cfg.repo}`);
  const base = opts.base || process.env.GITHUB_BASE_REF || String(repoInfo.default_branch ?? 'main');
  const ref = await gh(cfg, 'GET', `/repos/${cfg.repo}/git/ref/heads/${encodeURIComponent(base)}`);
  const baseSha = (ref.object as { sha?: string } | undefined)?.sha;
  if (!baseSha) throw new Error(`Cannot read the "${base}" branch on GitHub.`);
  await gh(cfg, 'POST', `/repos/${cfg.repo}/git/refs`, { ref: `refs/heads/${opts.branch}`, sha: baseSha });
  for (const file of opts.files) {
    await gh(cfg, 'PUT', `/repos/${cfg.repo}/contents/${file.path.split('/').map(encodeURIComponent).join('/')}`, {
      message: opts.title,
      content: Buffer.from(file.content, 'utf8').toString('base64'),
      branch: opts.branch,
    });
  }
  const pr = await gh(cfg, 'POST', `/repos/${cfg.repo}/pulls`, {
    title: opts.title,
    head: opts.branch,
    base,
    body: opts.body,
    draft: true,
  });
  return {
    url: String(pr.html_url ?? ''),
    number: Number(pr.number ?? 0),
    branch: opts.branch,
    files: opts.files.map((f) => f.path),
  };
}
