import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stringify } from 'yaml';
import { formatDiagnosis } from './diagnose.js';
import { loadSpec } from './spec.js';
import { runSpec } from './runner.js';
import type { RunResult, TestSpec } from './types.js';

export interface DemoOptions {
  cwd?: string;
  headed?: boolean;
  noOpen?: boolean;
  /** Extra wait time for opening the browser (disabled in tests). */
  open?: boolean;
}

export interface DemoResult {
  demoApp: string;
  passedRun: RunResult;
  failedRun: RunResult;
  regressionFile: string;
  report: string;
  bugDetected: boolean;
  diagnosis: string;
  message: string;
}

/** Resolve the bundled demo shop page, both from dist/ and from source. */
export function demoAppPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '..', '..', 'examples', 'demo-app', 'shop-demo.html'),
    path.resolve(process.cwd(), 'examples', 'demo-app', 'shop-demo.html'),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) return file;
  }
  throw new Error(
    `The bundled demo app was not found. Looked for examples/demo-app/shop-demo.html near ${here}. Reinstall ruviqa or run inside the repository.`,
  );
}

function demoSpec(name: string, url: string, expectedTotal: string): TestSpec {
  return {
    name,
    platform: 'web',
    target: { url },
    timeoutMs: 4000,
    tags: ['demo', 'regression'],
    steps: [
      { kind: 'click', selector: '#add-headphones' },
      { kind: 'click', selector: '#add-keyboard' },
      { kind: 'fill', selector: '#coupon', value: 'SAVE10' },
      { kind: 'click', selector: '#apply-coupon' },
      { kind: 'expectText', text: '$148.00' },
      { kind: 'expectText', text: '$14.80' },
      { kind: 'expectText', text: expectedTotal },
    ],
    file: '',
    dir: '',
  };
}

function openReport(file: string): void {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', file] : [file];
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // Opening the report is optional.
  }
}

/** Run the bundled demo: a passing checkout and a deliberately buggy checkout. */
export async function runDemo(opts: DemoOptions = {}): Promise<DemoResult> {
  const cwd = opts.cwd ?? process.cwd();
  const appPath = demoAppPath();
  const appUrl = pathToFileURL(appPath).href;

  const goodSpec = demoSpec('Demo: successful checkout', appUrl, '$133.20');
  const passedRun = await runSpec(goodSpec, { cwd, headed: opts.headed, trace: true });

  // Keep a working copy with the bug enabled, so a real fix edits the app, not the test.
  const demoDir = path.join(cwd, '.ruvi', 'demo');
  const workingApp = path.join(demoDir, 'shop-demo.html');
  const source = fs.readFileSync(appPath, 'utf8');
  const bugLine = "var bugMode = params.get('bug') === '1';";
  if (!source.includes(bugLine)) {
    throw new Error('The bundled demo shop is missing its deliberate bug switch.');
  }
  fs.mkdirSync(demoDir, { recursive: true });
  fs.writeFileSync(workingApp, source.replace(bugLine, 'var bugMode = true;'));
  const bugUrl = pathToFileURL(workingApp).href;

  // Keep a real regression test that catches the double-discount bug.
  const regressionFile = path.join(demoDir, 'regression-checkout-total.yaml');
  const bugSpec = demoSpec('Demo: checkout total with SAVE10', bugUrl, '$133.20');
  bugSpec.file = regressionFile;
  bugSpec.dir = path.dirname(regressionFile);
  const yamlDoc = {
    name: bugSpec.name,
    platform: 'web',
    timeoutMs: 4000,
    tags: bugSpec.tags,
    target: bugSpec.target,
    steps: [
      { click: '#add-headphones' },
      { click: '#add-keyboard' },
      { fill: { selector: '#coupon', value: 'SAVE10' } },
      { click: '#apply-coupon' },
      { expectText: '$148.00' },
      { expectText: '$14.80' },
      { expectText: '$133.20' },
    ],
  };
  fs.mkdirSync(path.dirname(regressionFile), { recursive: true });
  fs.writeFileSync(regressionFile, stringify(yamlDoc, { lineWidth: 0 }));

  const failedRun = await runSpec(loadSpec(regressionFile, undefined, cwd), { cwd, headed: opts.headed, trace: true });
  const bugDetected = passedRun.status === 'passed' && failedRun.status === 'failed';
  const reportRel = path.join('runs', failedRun.id, 'report.html').split(path.sep).join('/');
  const diagnosis = formatDiagnosis(failedRun.diagnosis);
  const shouldOpen = opts.open ?? (!opts.noOpen && !process.env.CI);
  if (shouldOpen) openReport(path.join(cwd, 'runs', failedRun.id, 'report.html'));

  const lines: string[] = [];
  lines.push(`Demo shop: ${appPath}`);
  lines.push(`  [${passedRun.status === 'passed' ? 'PASS' : 'FAIL'}] ${passedRun.name} — runs/${passedRun.id}/report.html`);
  lines.push(`  [${failedRun.status === 'failed' ? 'BUG ' : 'PASS'}] ${failedRun.name} — runs/${failedRun.id}/report.html`);
  if (diagnosis) lines.push(diagnosis.split('\n').map((l) => `  ${l}`).join('\n'));
  lines.push(`  Regression test: ${path.relative(cwd, regressionFile).split(path.sep).join('/')}`);
  lines.push(`  Demo app copy: ${path.relative(cwd, workingApp).split(path.sep).join('/')} (edit it to simulate a fix)`);
  lines.push(`  Report: ${reportRel}`);
  if (failedRun.trace) lines.push(`  Trace: runs/${failedRun.id}/${failedRun.trace} — open with "ruvi trace ${failedRun.id}"`);
  lines.push('');
  lines.push('Next:');
  lines.push(`  ruvi run ${path.relative(cwd, regressionFile).split(path.sep).join('/')}`);
  lines.push('  ruvi trace ' + failedRun.id);
  lines.push('  ruvi verify --last-failure');

  return {
    demoApp: appPath,
    passedRun,
    failedRun,
    regressionFile: path.relative(cwd, regressionFile).split(path.sep).join('/'),
    report: reportRel,
    bugDetected,
    diagnosis,
    message: lines.join('\n'),
  };
}
