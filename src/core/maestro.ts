import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { errorMessage } from '../drivers/util.js';
import { renderReportHtml, renderRunMarkdown } from './report.js';
import { describeStep } from './spec.js';
import type { RunOptions } from './runner.js';
import type { RunResult, TestSpec } from './types.js';

const SUPPORTED = ['launch', 'goto', 'tap', 'input', 'assert', 'wait'];

/**
 * Turn a RUVI test into a Maestro flow file (https://maestro.mobile.dev).
 * Maestro uses plain text or ids, so plain-English prompts should be short and
 * match visible text or accessibility ids.
 */
export function toMaestroFlow(spec: TestSpec): string {
  const appId = spec.target.appId ?? spec.target.bundleId;
  if (!appId) {
    throw new Error('A Maestro test needs "appId" (or "bundleId" on iOS) in target.');
  }
  const lines: string[] = [`appId: ${JSON.stringify(appId)}`, '---'];
  for (let i = 0; i < spec.steps.length; i++) {
    const step = spec.steps[i];
    switch (step.kind) {
      case 'launch':
        lines.push(step.target && step.target !== appId ? `- launchApp:\n    appId: ${JSON.stringify(step.target)}` : '- launchApp');
        break;
      case 'goto':
        lines.push(`- openLink: ${JSON.stringify(step.url)}`);
        break;
      case 'tap':
        lines.push(`- tapOn: ${JSON.stringify(step.prompt)}`);
        break;
      case 'input':
        lines.push(`- tapOn: ${JSON.stringify(step.prompt)}`, `- inputText: ${JSON.stringify(step.value)}`);
        break;
      case 'assert':
        lines.push(`- assertVisible: ${JSON.stringify(step.prompt)}`);
        break;
      case 'wait':
        lines.push('- waitForAnimationToEnd');
        break;
      default: {
        throw new Error(
          `The Maestro engine does not support step ${i + 1} ("${step.kind}"). Maestro tests support: ${SUPPORTED.join(', ')}. Use the default Midscene engine (remove "engine: maestro") for deterministic steps, vision steps, query, and visual diff.`,
        );
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

function maestroId(date: Date): string {
  return `${date.toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
}

/**
 * Run a test with the Maestro CLI (`maestro test <flow>`).
 * Writes artifacts/maestro-flow.yaml and artifacts/maestro-output.txt, plus the normal reports.
 */
export async function runMaestro(spec: TestSpec, opts: RunOptions = {}): Promise<RunResult> {
  const cwd = opts.cwd ?? process.cwd();
  const dryRun = !!opts.dryRun;
  const startedAt = new Date();
  const runId = maestroId(startedAt);
  const runDir = path.resolve(cwd, opts.artifactsRoot ?? 'runs', runId);
  const artifactsDir = path.join(runDir, 'artifacts');
  fs.mkdirSync(artifactsDir, { recursive: true });

  const result: RunResult = {
    id: runId,
    name: spec.name,
    platform: spec.platform,
    file: path.relative(cwd, spec.file) || spec.file,
    status: 'failed',
    dryRun,
    startedAt: startedAt.toISOString(),
    endedAt: startedAt.toISOString(),
    durationMs: 0,
    steps: spec.steps.map((step, i) => ({
      index: i + 1,
      step,
      title: describeStep(step),
      status: 'skipped',
      ms: 0,
    })),
    artifactsDir,
  };

  const t0 = Date.now();
  let failed = false;
  try {
    const flow = toMaestroFlow(spec);
    const flowFile = path.join(artifactsDir, 'maestro-flow.yaml');
    fs.writeFileSync(flowFile, flow);

    if (dryRun) {
      for (const sr of result.steps) {
        sr.status = 'passed';
        sr.detail = 'simulated (Maestro flow saved: artifacts/maestro-flow.yaml)';
        opts.onStep?.(sr);
      }
    } else {
      const probe = spawnSync('maestro', ['--version'], { encoding: 'utf8', timeout: 8000 });
      if (probe.error || probe.status !== 0) {
        throw new Error(
          'The "maestro" command was not found. Install the Maestro CLI and Java: https://maestro.mobile.dev/getting-started/installing-maestro. Start an Android emulator or connect a device, then run again. Use --dry-run or "ruvi maestro <test.yaml>" to check the generated flow without Maestro.',
        );
      }
      const timeoutMs = Math.max(60_000, (spec.timeoutMs ?? 30_000) * Math.max(1, spec.steps.length));
      opts.onLog?.(`running Maestro flow: ${path.relative(cwd, flowFile)}`);
      // target.deviceId picks a device when more than one is connected (Maestro's --udid flag).
      const maestroArgs = ['test', ...(spec.target.deviceId ? ['--udid', spec.target.deviceId] : []), flowFile];
      const res = spawnSync('maestro', maestroArgs, { cwd: spec.dir, encoding: 'utf8', timeout: timeoutMs });
      const output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
      fs.writeFileSync(path.join(artifactsDir, 'maestro-output.txt'), output);
      if (res.error) {
        throw new Error(`Maestro did not finish: ${res.error.message}. See artifacts/maestro-output.txt.`);
      }
      const tail = output.split('\n').slice(-25).join('\n');
      if (res.status !== 0) {
        failed = true;
        result.error = `Maestro test failed (exit code ${res.status}). See artifacts/maestro-output.txt.`;
        // Maestro reports only the flow result, not one status per RUVI step.
        for (let i = 0; i < result.steps.length; i++) {
          const sr = result.steps[i];
          if (i === result.steps.length - 1) {
            sr.status = 'failed';
            sr.error = tail || `Maestro exited with code ${res.status}.`;
          } else {
            sr.status = 'skipped';
            sr.detail = 'Maestro runs the whole flow at once; see artifacts/maestro-output.txt.';
          }
          opts.onStep?.(sr);
        }
      } else {
        for (const sr of result.steps) {
          sr.status = 'passed';
          sr.detail = 'Maestro flow passed';
          opts.onStep?.(sr);
        }
      }
    }
  } catch (err) {
    failed = true;
    result.error = errorMessage(err);
    opts.onLog?.(result.error);
  }

  const endedAt = new Date();
  result.status = failed ? 'failed' : 'passed';
  result.endedAt = endedAt.toISOString();
  result.durationMs = endedAt.getTime() - t0;
  const perStep = result.steps.length > 0 ? Math.round(result.durationMs / result.steps.length) : 0;
  for (const sr of result.steps) if (sr.status === 'passed') sr.ms = perStep;

  fs.writeFileSync(path.join(runDir, 'result.json'), JSON.stringify(result, null, 2));
  fs.writeFileSync(path.join(runDir, 'report.html'), renderReportHtml(result));
  fs.writeFileSync(path.join(runDir, 'report.md'), renderRunMarkdown(result));
  return result;
}
