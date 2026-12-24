import type { RunResult, StepResult } from './types.js';

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stepClass(status: StepResult['status']): string {
  if (status === 'passed') return 'pass';
  if (status === 'failed') return 'fail';
  return 'skip';
}

const BASE_CSS = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 32px 20px 64px; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: #f4f6f9; color: #17202a; }
  main { max-width: 980px; margin: 0 auto; }
  a { color: #1f5fd1; }
  .top { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; margin-bottom: 18px; }
  h1 { font-size: 24px; margin: 0; }
  h2 { font-size: 15px; margin: 0 0 12px; color: #44515f; text-transform: uppercase; letter-spacing: .04em; }
  .meta { color: #5a6877; font-size: 13px; margin-top: 6px; }
  .card { background: #fff; border: 1px solid #dfe5ec; border-radius: 12px; padding: 18px 20px; margin-bottom: 16px; }
  .badge { display: inline-block; padding: 5px 11px; border-radius: 999px; font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; }
  .badge.pass { background: #dafbe1; color: #116329; }
  .badge.fail { background: #ffebe9; color: #a40e26; }
  .badge.skip { background: #eaeef2; color: #57606a; }
  .badge.sev-critical { background: #a40e26; color: #fff; }
  .badge.sev-high { background: #ffebe9; color: #a40e26; }
  .badge.sev-medium { background: #fff4d6; color: #7a5200; }
  .badge.sev-low { background: #eaeef2; color: #44515f; }
  table { width: 100%; border-collapse: collapse; }
  td { vertical-align: top; padding: 12px 10px; border-top: 1px solid #edf1f5; }
  tr:first-child td { border-top: 0; }
  td.num { width: 32px; color: #7b8794; font-variant-numeric: tabular-nums; }
  td.ms { width: 78px; text-align: right; color: #5a6877; font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .row.fail { background: #fff8f8; }
  .title { font-weight: 600; line-height: 1.4; }
  .detail { margin-top: 4px; font-size: 13px; color: #5a6877; white-space: pre-wrap; word-break: break-word; }
  .tag { font-size: 11px; background: #ddf4ff; color: #0969da; padding: 2px 7px; border-radius: 999px; margin-left: 4px; vertical-align: middle; }
  .tag.heal { background: #f3e8ff; color: #6b21a8; }
  .error { margin: 8px 0 0; padding: 10px 12px; background: #ffebe9; color: #82071e; border-radius: 8px; font-size: 12.5px; white-space: pre-wrap; word-break: break-word; }
  .shot { display: block; margin-top: 10px; max-width: 100%; max-height: 420px; border: 1px solid #dfe5ec; border-radius: 8px; }
  video { display: block; margin-top: 10px; width: 100%; max-height: 480px; border: 1px solid #dfe5ec; border-radius: 8px; background: #000; }
  pre { margin: 0; font-size: 12.5px; white-space: pre-wrap; word-break: break-word; }
  .foot { color: #7b8794; font-size: 12px; margin-top: 22px; }
  code { background: #eef2f6; padding: 1px 5px; border-radius: 5px; font-size: 12.5px; }
`;

export function renderReportHtml(run: RunResult): string {
  const rows = run.steps
    .map((sr) => {
      const shot = sr.screenshot
        ? `<a href="${escapeHtml(sr.screenshot)}"><img class="shot" src="${escapeHtml(sr.screenshot)}" alt="Screenshot for step ${sr.index}" /></a>`
        : '';
      const detail = sr.detail ? `<div class="detail">${escapeHtml(sr.detail)}</div>` : '';
      const cached = sr.cached ? `<span class="tag">cached</span>` : '';
      const healed = sr.healed ? `<span class="tag heal">healed</span>` : '';
      const error = sr.error ? `<pre class="error">${escapeHtml(sr.error)}</pre>` : '';
      const diffImg = sr.diff
        ? `<div class="detail">Visual diff (red = changed pixels):</div><a href="${escapeHtml(sr.diff)}"><img class="shot" src="${escapeHtml(sr.diff)}" alt="Visual diff for step ${sr.index}" /></a>`
        : '';
      const actualImg = sr.actual
        ? `<div class="detail">Current screenshot (waiting for baseline approval in the dashboard):</div><a href="${escapeHtml(sr.actual)}"><img class="shot" src="${escapeHtml(sr.actual)}" alt="Current screenshot for step ${sr.index}" /></a>`
        : '';
      return `<tr class="row ${stepClass(sr.status)}">
        <td class="num">${sr.index}</td>
        <td>
          <div class="title">${escapeHtml(sr.title)} ${cached}${healed}</div>
          ${detail}${error}${diffImg}${actualImg}${shot}
        </td>
        <td><span class="badge ${stepClass(sr.status)}">${escapeHtml(sr.status)}</span></td>
        <td class="ms">${sr.ms} ms</td>
      </tr>`;
    })
    .join('\n');

  const video = run.video
    ? `<section class="card"><h2>Video</h2><video controls src="${escapeHtml(run.video)}"></video></section>`
    : '';

  const queries =
    run.queries && Object.keys(run.queries).length > 0
      ? `<section class="card"><h2>Queries</h2><pre>${escapeHtml(JSON.stringify(run.queries, null, 2))}</pre></section>`
      : '';

  const errorBlock = run.error
    ? `<section class="card"><h2>Run error</h2><pre class="error">${escapeHtml(run.error)}</pre></section>`
    : '';

  const diagnosisBlock = run.diagnosis
    ? `<section class="card">
        <h2>Diagnosis${run.diagnosis.ai ? ` (AI${run.diagnosis.model ? `: ${escapeHtml(run.diagnosis.model)}` : ''})` : ''}</h2>
        <div class="detail" style="font-size:14px;color:#17202a">${escapeHtml(run.diagnosis.summary)}</div>
        <div class="meta">Cause: ${escapeHtml(run.diagnosis.cause)}</div>
        ${run.diagnosis.evidence.length > 0 ? `<h2 style="margin-top:14px">Evidence</h2><ul class="detail">${run.diagnosis.evidence.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>` : ''}
        ${run.diagnosis.suggestions.length > 0 ? `<h2 style="margin-top:14px">Suggested next steps</h2><ul class="detail">${run.diagnosis.suggestions.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul>` : ''}
      </section>`
    : '';

  const traceBlock = run.trace
    ? `<section class="card"><h2>Playwright trace</h2><div class="detail"><a href="${escapeHtml(run.trace)}" download>trace.zip</a> — open with <code>ruvi trace ${escapeHtml(run.id)}</code> (DOM snapshots, screenshots, console and network).</div></section>`
    : '';

  const usageBlock = run.aiUsage
    ? `<section class="card"><h2>AI usage</h2><pre>${escapeHtml(formatUsageLines(run))}</pre></section>`
    : '';

  const logsBlock = run.logs && run.logs.length > 0
    ? `<section class="card"><h2>Browser logs</h2><pre>${escapeHtml(run.logs.join('\n'))}</pre></section>`
    : '';

  const metaBits = [
    run.platform,
    run.browser ?? '',
    run.viewport ? `${run.viewport.width}x${run.viewport.height}` : '',
    run.profile ? `profile ${run.profile}` : '',
    run.caseLabel ? `case ${run.caseLabel}` : '',
    run.tags && run.tags.length > 0 ? `tags: ${run.tags.join(', ')}` : '',
    run.dryRun ? 'dry run (simulated)' : '',
    run.startedAt,
    `${run.durationMs} ms`,
  ].filter(Boolean);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(run.name)} — RUVI report</title>
<style>${BASE_CSS}</style>
</head>
<body>
<main>
  <div class="top">
    <div>
      <h1>${escapeHtml(run.name)}</h1>
      <div class="meta">${escapeHtml(metaBits.join(' · '))}</div>
    </div>
    <span class="badge ${stepClass(run.status)}">${escapeHtml(run.status)}</span>
  </div>

  ${errorBlock}
  ${diagnosisBlock}
  ${traceBlock}
  ${usageBlock}

  <section class="card">
    <h2>Steps</h2>
    <table>
      <tbody>
        ${rows}
      </tbody>
    </table>
  </section>

  ${video}
  ${queries}
  ${logsBlock}

  <div class="foot">Test: ${escapeHtml(run.file)} · Run: ${escapeHtml(run.id)}</div>
</main>
</body>
</html>`;
}

function formatUsageLines(run: RunResult): string {
  const u = run.aiUsage!;
  const lines: string[] = [];
  lines.push(`Calls: ${u.calls}`);
  lines.push(`Duration: ${u.durationMs} ms`);
  if (u.models && u.models.length > 0) lines.push(`Models: ${u.models.join(', ')}`);
  if (u.totalTokens !== undefined) {
    lines.push(`Tokens: ${u.totalTokens}${u.promptTokens !== undefined || u.completionTokens !== undefined ? ` (prompt ${u.promptTokens ?? 0}, completion ${u.completionTokens ?? 0})` : ''}`);
  }
  lines.push(`Estimated cost: $${u.estimatedCostUsd.toFixed(6)}`);
  return lines.join('\n');
}

/** Markdown version of a run report (saved as report.md next to report.html). */
export function renderRunMarkdown(run: RunResult): string {
  const lines: string[] = [];
  lines.push(`# ${run.name}`);
  lines.push('');
  lines.push(`- Status: **${run.status}**${run.dryRun ? ' (dry run, simulated)' : ''}`);
  lines.push(`- Platform: ${run.platform}`);
  if (run.browser) lines.push(`- Browser: ${run.browser}`);
  if (run.viewport) lines.push(`- Viewport: ${run.viewport.width}x${run.viewport.height}`);
  if (run.profile) lines.push(`- Profile: ${run.profile}`);
  if (run.caseLabel) lines.push(`- Case: ${run.caseLabel}`);
  if (run.tags && run.tags.length > 0) lines.push(`- Tags: ${run.tags.join(', ')}`);
  lines.push(`- Started: ${run.startedAt}`);
  lines.push(`- Duration: ${run.durationMs} ms`);
  lines.push(`- Test file: \`${run.file}\``);
  lines.push(`- Run id: \`${run.id}\``);
  lines.push('');
  if (run.error) {
    lines.push('## Run error');
    lines.push('');
    lines.push('```');
    lines.push(run.error);
    lines.push('```');
    lines.push('');
  }
  if (run.diagnosis) {
    lines.push(`## Diagnosis${run.diagnosis.ai ? ` (AI${run.diagnosis.model ? `: ${run.diagnosis.model}` : ''})` : ''}`);
    lines.push('');
    lines.push(run.diagnosis.summary);
    lines.push('');
    lines.push(`Cause: ${run.diagnosis.cause}`);
    lines.push('');
    if (run.diagnosis.evidence.length > 0) {
      lines.push('**Evidence**');
      lines.push('');
      for (const e of run.diagnosis.evidence) lines.push(`- ${e}`);
      lines.push('');
    }
    if (run.diagnosis.suggestions.length > 0) {
      lines.push('**Suggested next steps**');
      lines.push('');
      for (const s of run.diagnosis.suggestions) lines.push(`- ${s}`);
      lines.push('');
    }
  }
  if (run.aiUsage) {
    lines.push('## AI usage');
    lines.push('');
    lines.push('```');
    lines.push(formatUsageLines(run));
    lines.push('```');
    lines.push('');
  }
  if (run.trace) {
    lines.push(`Playwright trace: [${run.trace}](${run.trace}) (open with \`ruvi trace ${run.id}\`)`);
    lines.push('');
  }
  lines.push('## Steps');
  lines.push('');
  lines.push('| # | Step | Status | Time | Notes |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const sr of run.steps) {
    const notes: string[] = [];
    if (sr.cached) notes.push('cached');
    if (sr.healed) notes.push(`healed: \`${sr.healed.from}\` → \`${sr.healed.to}\``);
    if (sr.error) notes.push(sr.error.replace(/\|/g, '\\|').replace(/\n+/g, ' '));
    else if (sr.detail) notes.push(sr.detail.replace(/\|/g, '\\|').replace(/\n+/g, ' '));
    if (sr.diff) notes.push(`[visual diff](${sr.diff})`);
    if (sr.screenshot) notes.push(`[screenshot](${sr.screenshot})`);
    lines.push(`| ${sr.index} | ${sr.title.replace(/\|/g, '\\|')} | ${sr.status} | ${sr.ms} ms | ${notes.join('; ')} |`);
  }
  lines.push('');
  if (run.video) {
    lines.push(`Video: [${run.video}](${run.video})`);
    lines.push('');
  }
  if (run.queries && Object.keys(run.queries).length > 0) {
    lines.push('## Queries');
    lines.push('');
    lines.push('```json');
    lines.push(JSON.stringify(run.queries, null, 2));
    lines.push('```');
    lines.push('');
  }
  if (run.logs && run.logs.length > 0) {
    lines.push('## Browser logs');
    lines.push('');
    lines.push('```');
    lines.push(run.logs.join('\n'));
    lines.push('```');
    lines.push('');
  }
  return lines.join('\n');
}

/** JUnit XML for CI systems. One testcase per step. */
export function renderJunit(results: RunResult[]): string {
  // Strip ANSI escape sequences and characters that XML 1.0 does not allow.
  const xmlClean = (v: unknown) =>
    String(v ?? '')
      .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '');
  const xmlEsc = (v: unknown) =>
    xmlClean(v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  const suites = results
    .map((run) => {
      const failures = run.steps.filter((s) => s.status === 'failed').length + (run.error ? 1 : 0);
      const seconds = (run.durationMs / 1000).toFixed(3);
      const cases = run.steps
        .map((sr) => {
          const name = xmlEsc(`${sr.index}. ${sr.title}`);
          const time = (sr.ms / 1000).toFixed(3);
          if (sr.status === 'failed') {
            return `    <testcase name="${name}" classname="${xmlEsc(run.platform)}" time="${time}"><failure message="${xmlEsc(sr.error ?? 'Step failed')}">${xmlEsc(sr.error ?? '')}</failure></testcase>`;
          }
          if (sr.status === 'skipped') {
            return `    <testcase name="${name}" classname="${xmlEsc(run.platform)}" time="${time}"><skipped /></testcase>`;
          }
          return `    <testcase name="${name}" classname="${xmlEsc(run.platform)}" time="${time}" />`;
        })
        .join('\n');
      const setupError = run.error
        ? `    <testcase name="setup" classname="${xmlEsc(run.platform)}" time="0"><failure message="${xmlEsc(run.error)}">${xmlEsc(run.error)}</failure></testcase>\n`
        : '';
      return `  <testsuite name="${xmlEsc(run.name)}" tests="${run.steps.length + (run.error ? 1 : 0)}" failures="${failures}" skipped="${run.steps.filter((s) => s.status === 'skipped').length}" time="${seconds}" timestamp="${xmlEsc(run.startedAt)}">\n${setupError}${cases}\n  </testsuite>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>\n${suites}\n</testsuites>\n`;
}
