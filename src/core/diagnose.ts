import fs from 'node:fs';
import path from 'node:path';
import { chatJson, errorText, resolveAiConfig } from './ai.js';
import { memorySection } from './memory.js';
import { isSafeRunId, loadRunResult } from './cluster.js';
import { isInside } from './security.js';
import { firstErrorLine, isInfrastructureError } from './errors.js';
import { renderReportHtml, renderRunMarkdown } from './report.js';
import type { Diagnosis, RunResult, StepResult } from './types.js';

function oneLine(text: string, max = 220): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}...` : line;
}

function moneyValues(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\$\s?\d[\d,]*(?:\.\d+)?/g)) {
    const value = m[0].replace(/\s+/g, '');
    if (!out.includes(value)) out.push(value);
  }
  return out.slice(0, 6);
}

function failedStep(run: RunResult): StepResult | undefined {
  return run.steps.find((s) => s.status === 'failed');
}

/** Build a local diagnosis from the run result and failure context. No model call. */
export function heuristicDiagnosis(run: RunResult): Diagnosis {
  const step = failedStep(run);
  const error = step?.error || run.error || '';
  const line = firstErrorLine(error);
  const evidence: string[] = [];
  const suggestions: string[] = [];
  let cause: Diagnosis['cause'] = 'unknown';
  let summary = '';

  if (step) evidence.push(`Failed step ${step.index}: ${step.title}`);
  if (line) evidence.push(`Error: ${oneLine(line, 400)}`);
  if (step?.screenshot) evidence.push(`Screenshot: runs/${run.id}/${step.screenshot}`);
  if (step?.diff) evidence.push(`Visual diff: runs/${run.id}/${step.diff}`);
  if (run.trace) evidence.push(`Playwright trace: runs/${run.id}/${run.trace} (run: ruvi trace ${run.id})`);
  if (step?.pageUrl) evidence.push(`Page: ${step.pageUrl}`);
  const consoleErrors = (run.logs ?? []).filter((l) => /page error:|console error:|net::|ERR_/i.test(l));
  for (const l of consoleErrors.slice(-3)) evidence.push(`Console: ${oneLine(l, 240)}`);

  if (isInfrastructureError(error)) {
    cause = 'environment';
    summary = 'The browser or network failed before the test could check the app.';
    suggestions.push('Run "ruvi doctor" and check the browser install and network connection.');
    suggestions.push('Make sure the app under test is running, then run the test again.');
  } else if (run.error) {
    cause = 'environment';
    summary = `The test could not start: ${oneLine(run.error, 180)}`;
    suggestions.push('Fix the run setup or target URL, then run the test again.');
  } else if (step?.step.kind === 'expectText' || step?.step.kind === 'expectNotText') {
    const expected = step.step.text;
    const pageText = step.pageText || '';
    const prices = moneyValues(pageText);
    if (step.step.kind === 'expectText' && prices.length > 0) {
      const expectedPrices = moneyValues(expected);
      const different = expectedPrices.length > 0 && !expectedPrices.some((p) => prices.includes(p));
      summary = different
        ? `Expected "${expected}" but the page shows ${prices.join(', ')}.`
        : `Expected text "${expected}" was not visible, but the page shows ${prices.join(', ')}.`;
      cause = 'product';
      evidence.push(`Page shows: ${prices.join(', ')}`);
      suggestions.push('Check the calculation or data that produced the displayed value.');
      suggestions.push('If the new value is correct, update the expected value in the test.');
    } else if (step.step.kind === 'expectText') {
      summary = `Expected text "${expected}" was not found on the visible page.`;
      cause = 'product';
      suggestions.push('Check that the page reached the expected state and still shows this text.');
      if (pageText) evidence.push(`Page text: ${oneLine(pageText, 300)}`);
      suggestions.push('If the wording changed on purpose, update the test.');
    } else {
      summary = `Text "${expected}" is still visible on the page.`;
      cause = 'product';
      suggestions.push('Check whether the message should disappear after this action.');
      suggestions.push('If the message is expected, update the test.');
    }
  } else if (step?.step.kind === 'visual') {
    cause = 'product';
    summary = `The screen no longer matches the visual baseline "${step.step.name}".`;
    suggestions.push('Open the run report and compare the screenshot with the baseline.');
    suggestions.push('If the change is intended, approve it in the dashboard or run with --update-baselines.');
  } else if (step?.step.kind === 'request') {
    cause = 'product';
    summary = `The API check failed: ${oneLine(line || 'request failed', 180)}`;
    suggestions.push('Check the API base URL, status code and response body in the test.');
    suggestions.push('Make sure the backend is running and returns the expected data.');
  } else if (step?.step.kind === 'a11y') {
    cause = 'product';
    summary = 'The page has accessibility issues.';
    suggestions.push('Fix the listed accessibility issues in the page markup.');
  } else if (step?.step.kind === 'performance') {
    cause = 'product';
    summary = `The page missed a performance threshold: ${oneLine(line, 160)}`;
    suggestions.push('Inspect slow requests or heavy assets, then rerun the performance check.');
  } else if (step?.step.kind === 'expectVisible' || step?.step.kind === 'expectHidden' || /waiting for|timeout|not found/i.test(line)) {
    cause = 'test';
    summary = step
      ? `The page did not match the check "${step.title}" in time.`
      : `The step timed out: ${oneLine(line, 180)}`;
    suggestions.push('Check the selector or expected state at this point in the flow.');
    if (step?.step.kind === 'click' || step?.step.kind === 'fill' || step?.step.kind === 'select') {
      suggestions.push('Run with --heal or use "ruvi generate" to get an updated selector.');
    }
    if (step?.pageUrl) suggestions.push('Open the page headed (--headed) or inspect the screenshot to see the actual state.');
  } else {
    cause = step ? 'test' : 'unknown';
    summary = line ? `The step failed: ${oneLine(line, 180)}` : 'The test failed without an error message.';
    suggestions.push('Read the error and screenshot in the report, then fix the step or the app.');
  }

  if (suggestions.length === 0) suggestions.push('Open the run report to inspect the failed step.');
  if (evidence.length === 0) evidence.push(`Run: ${run.id}`);
  return { summary, cause, evidence, suggestions, generatedAt: new Date().toISOString() };
}

function cleanList(value: unknown, max = 8): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
    .map((v) => v.trim().slice(0, 500))
    .slice(0, max);
}

/**
 * Diagnose a failed run. Uses a configured AI model when useAi is true (or
 * opts.ai === true); otherwise it returns the local rule-based diagnosis.
 */
export async function diagnoseRun(
  run: RunResult,
  opts: { cwd?: string; useAi?: boolean } = {},
): Promise<Diagnosis> {
  const local = heuristicDiagnosis(run);
  if (run.status !== 'failed') {
    return {
      summary: 'The run passed. There is no failure to diagnose.',
      cause: 'unknown',
      evidence: [`Run ${run.id} passed in ${run.durationMs} ms.`],
      suggestions: [],
      generatedAt: new Date().toISOString(),
    };
  }
  if (!opts.useAi) return local;
  const cfg = await resolveAiConfig();
  if (!cfg) return local;

  const step = failedStep(run);
  const cwd = opts.cwd ?? process.cwd();
  let screenshot: Buffer | undefined;
  if (step?.screenshot) {
    try {
      screenshot = fs.readFileSync(path.join(cwd, 'runs', run.id, step.screenshot));
    } catch {
      screenshot = undefined;
    }
  }
  const parts: string[] = [];
  parts.push(`Test: ${run.name} (${run.file})`);
  parts.push(`Platform: ${run.platform}${run.browser ? `, browser: ${run.browser}` : ''}`);
  if (step) {
    parts.push(`Failed step ${step.index}: ${step.title}`);
    parts.push(`Step definition: ${JSON.stringify(step.step).slice(0, 1200)}`);
    parts.push(`Error: ${(step.error ?? '').slice(0, 1600)}`);
    if (step.pageUrl) parts.push(`Page URL: ${step.pageUrl}`);
    if (step.pageText) parts.push(`Visible page text (truncated):\n${step.pageText.slice(0, 2500)}`);
  }
  if (run.error) parts.push(`Run error: ${run.error.slice(0, 1200)}`);
  const memory = memorySection(cwd).trim();
  if (memory) parts.push(memory);
  const logs = (run.logs ?? []).slice(-12);
  if (logs.length > 0) parts.push(`Recent browser logs:\n${logs.join('\n').slice(0, 1600)}`);
  parts.push('A test failure can be a product bug, a wrong test/selector, or an environment problem.');
  parts.push('Reply as JSON: {"summary":"short root cause","cause":"product|test|environment|unknown","evidence":["fact with supporting detail"],"suggestions":["specific next step"]}');

  try {
    const res = await chatJson<Record<string, unknown>>(
      cfg,
      [
        { role: 'system', content: 'You diagnose failed UI and API tests from evidence. Reply with JSON only.' },
        { role: 'user', content: parts.join('\n\n'), images: screenshot && screenshot.length < 3_000_000 ? [screenshot] : undefined },
      ],
      { maxTokens: 900 },
    );
    const summary = typeof res.summary === 'string' && res.summary.trim() ? res.summary.trim().slice(0, 600) : local.summary;
    const causeRaw = typeof res.cause === 'string' ? res.cause.toLowerCase() : '';
    const cause: Diagnosis['cause'] = ['product', 'test', 'environment', 'unknown'].includes(causeRaw)
      ? (causeRaw as Diagnosis['cause'])
      : local.cause;
    const evidence = cleanList(res.evidence);
    const suggestions = cleanList(res.suggestions);
    return {
      summary,
      cause,
      evidence: evidence.length > 0 ? evidence : local.evidence,
      suggestions: suggestions.length > 0 ? suggestions : local.suggestions,
      ai: true,
      model: cfg.model,
      generatedAt: new Date().toISOString(),
    };
  } catch (err) {
    const fallback = { ...local };
    fallback.evidence = [...fallback.evidence, `AI diagnosis was not available: ${oneLine(errorText(err), 200)}`];
    return fallback;
  }
}

/** Diagnose a saved run, update its result and reports, and return the diagnosis. */
export async function diagnoseSavedRun(
  cwd: string,
  selector = 'latest-failed',
  opts: { useAi?: boolean } = {},
): Promise<{ run: RunResult; diagnosis: Diagnosis; updated: boolean }> {
  const run = loadRunResult(cwd, selector);
  const diagnosis = await diagnoseRun(run, { cwd, useAi: opts.useAi });
  run.diagnosis = diagnosis;
  let updated = false;
  const root = path.resolve(cwd, 'runs');
  const runId = selector === 'latest' || selector === 'latest-failed' ? run.id : selector;
  const runDir = path.resolve(root, runId);
  const resultFile = path.join(runDir, 'result.json');
  const safeDir =
    isSafeRunId(runId) &&
    path.dirname(runDir) === root &&
    isInside(root, runDir) &&
    isInside(root, resultFile);
  if (safeDir && fs.existsSync(resultFile)) {
    try {
      fs.writeFileSync(resultFile, JSON.stringify(run, null, 2));
      fs.writeFileSync(path.join(runDir, 'report.html'), renderReportHtml(run));
      fs.writeFileSync(path.join(runDir, 'report.md'), renderRunMarkdown(run));
      updated = true;
    } catch {
      updated = false;
    }
  }
  return { run, diagnosis, updated };
}

/** Short text form used by CLI and MCP. */
export function formatDiagnosis(d: Diagnosis | undefined): string {
  if (!d) return '';
  const lines = [`Diagnosis (${d.cause}${d.ai && d.model ? `, AI: ${d.model}` : ''}): ${d.summary}`];
  for (const e of d.evidence.slice(0, 6)) lines.push(`  Evidence: ${e}`);
  for (const s of d.suggestions.slice(0, 5)) lines.push(`  Suggestion: ${s}`);
  return lines.join('\n');
}
