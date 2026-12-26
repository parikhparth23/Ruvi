// Integration and unit tests for RUVI's daily-driver features:
// demo, diagnosis, trace, regression workflow, browser matrix, API testing,
// data cases, accessibility, performance, profiles, mocks, clustering,
// Playwright export, watch mode, and AI usage tracking.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

const repo = process.cwd();
const dist = path.join(repo, 'dist');
const cli = path.join(dist, 'cli.js');
const demoApp = path.join(repo, 'examples', 'demo-app', 'shop-demo.html');
const demoUrl = pathToFileURL(demoApp).href;
assert.ok(fs.existsSync(cli), 'Run npm run build first, then start tests from the RUVI repository root.');
assert.ok(fs.existsSync(demoApp), 'The bundled demo shop page is missing.');
const requireFromRepo = createRequire(path.join(repo, 'package.json'));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-features-'));
const originalEnv = { ...process.env };
after(() => {
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, originalEnv);
  fs.rmSync(scratch, { recursive: true, force: true });
});
const tmp = () => fs.mkdtempSync(path.join(scratch, 'case-'));
const cleanEnv = { ...originalEnv, CI: '1' };
for (const key of ['MIDSCENE_MODEL_API_KEY', 'MIDSCENE_MODEL_NAME', 'MIDSCENE_MODEL_BASE_URL', 'MIDSCENE_MODEL_FAMILY', 'RUVI_PROFILE']) {
  delete cleanEnv[key];
}

function runCli(cwd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd,
      env: { ...cleanEnv, ...(opts.env ?? {}) },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ status: null, stdout, stderr: `${stderr}\nTIMEOUT` });
    }, opts.timeout ?? 60000);
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

function startServer(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

const load = (file) => import(pathToFileURL(path.join(dist, file)).href);

function appHandler(state) {
  return (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/page.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>RUVI feature page</title></head>` +
          `<body style="background:#fff;color:#111"><main><h1>RUVI feature page</h1><button id="load" type="button" style="min-height:32px">Load</button><div id="result">none</div>` +
          `<script>document.getElementById('load').onclick=async()=>{try{const r=await fetch('/api/data');` +
          `if(!r.ok) throw new Error('bad status');const d=await r.json();` +
          `document.getElementById('result').textContent=d.message;}catch(e){document.getElementById('result').textContent='ERROR';}}</script></main></body></html>`,
      );
      return;
    }
    if (url.pathname === '/bad.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<html><head></head><body><img src="missing.png"><button></button><input id="dup"><div id="dup"></div></body></html>');
      return;
    }
    if (url.pathname === '/api/data') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'REAL' }));
      return;
    }
    if (url.pathname === '/api/echo' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, echo: JSON.parse(body || '{}') }));
      });
      return;
    }
    if (url.pathname === '/api/status') {
      res.writeHead(state.fixed ? 200 : 500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: state.fixed }));
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  };
}

test('demo runs the bundled shop, finds the double-discount bug, writes a trace and a regression test', async () => {
  const cwd = tmp();
  const res = await runCli(cwd, ['demo', '--no-open', '--json'], { timeout: 60000 });
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const demo = JSON.parse(res.stdout);
  assert.equal(demo.bugDetected, true);
  assert.equal(demo.passedRun.status, 'passed');
  assert.equal(demo.failedRun.status, 'failed');
  assert.equal(demo.failedRun.diagnosis.cause, 'product');
  assert.match(demo.failedRun.diagnosis.summary, /\$133\.20/);
  assert.match(demo.failedRun.diagnosis.summary, /\$118\.40/);
  assert.equal(demo.failedRun.trace, 'artifacts/trace.zip');
  const runDir = path.join(cwd, 'runs', demo.failedRun.id);
  assert.ok(fs.existsSync(path.join(runDir, 'artifacts', 'trace.zip')));
  const report = fs.readFileSync(path.join(runDir, 'report.html'), 'utf8');
  assert.match(report, /Diagnosis/);
  assert.match(report, /Playwright trace/);
  assert.match(report, /\$118\.40/);
  const regressionFile = path.join(cwd, demo.regressionFile);
  assert.ok(fs.existsSync(regressionFile));
  assert.match(fs.readFileSync(regressionFile, 'utf8'), /\$133\.20/);
  const lastFailure = JSON.parse(fs.readFileSync(path.join(cwd, '.ruvi', 'last-failure.json'), 'utf8'));
  assert.equal(lastFailure.runId, demo.failedRun.id);

  const trace = await runCli(cwd, ['trace', demo.failedRun.id, '--path']);
  assert.equal(trace.status, 0, trace.stderr);
  assert.ok(fs.existsSync(path.resolve(cwd, trace.stdout.trim())));

  const stillFails = await runCli(cwd, ['verify', '--last-failure', '--json']);
  assert.equal(stillFails.status, 1);
  const still = JSON.parse(stillFails.stdout);
  assert.equal(still.mode, 'last-failure');
  assert.equal(still.passed, false);
  assert.match(still.summary, /STILL FAILING/);

  // Simulate a real fix: replace the buggy app copy with the bundled fixed shop.
  const workingApp = path.join(cwd, '.ruvi', 'demo', 'shop-demo.html');
  assert.ok(fs.existsSync(workingApp));
  fs.copyFileSync(demoApp, workingApp);
  const fixed = await runCli(cwd, ['verify', '--last-failure', '--json']);
  assert.equal(fixed.status, 0, fixed.stderr + fixed.stdout);
  const fixedResult = JSON.parse(fixed.stdout);
  assert.equal(fixedResult.passed, true);
  assert.match(fixedResult.summary, /FIX VERIFIED/);
});

test('run supports tags, data cases, hooks, viewport matrix and traces', async () => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true });
  fs.writeFileSync(
    path.join(cwd, 'tests', 'features.yaml'),
    `name: Shop data cases
platform: web
tags: [smoke, checkout]
browser: chromium
timeoutMs: 5000
target:
  url: "${demoUrl}"
before:
  - click: "#add-headphones"
after:
  - expectVisible: "#subtotal"
cases:
  - caseName: valid-coupon
    code: SAVE10
    expected: "$53.10"
  - caseName: bad-coupon
    code: NOPE
    expected: "$59.00"
steps:
  - fill: { selector: "#coupon", value: "{{code}}" }
  - click: "#apply-coupon"
  - expectText: "{{expected}}"
  - a11y: {}
  - performance: { maxRequests: 30 }
`,
  );
  const res = await runCli(cwd, ['run', 'tests/features.yaml', '--tags', 'smoke', '--viewports', 'desktop,phone', '--trace', '--json']);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const results = JSON.parse(res.stdout);
  assert.equal(results.length, 4);
  for (const result of results) {
    assert.equal(result.status, 'passed');
    assert.equal(result.browser, 'chromium');
    assert.equal(result.trace, 'artifacts/trace.zip');
    assert.ok(fs.existsSync(path.join(cwd, 'runs', result.id, 'artifacts', 'trace.zip')));
    assert.ok(result.steps.some((s) => s.title.startsWith('[before]')));
    assert.ok(result.steps.some((s) => s.title.startsWith('[after]')));
    assert.ok(result.steps.some((s) => s.step.kind === 'a11y' && s.detail.includes('no accessibility issues')));
    assert.ok(result.steps.some((s) => s.step.kind === 'performance' && /load \d+ ms/.test(s.detail)));
  }
  assert.deepEqual([...new Set(results.map((r) => r.caseLabel))].sort(), ['bad-coupon', 'valid-coupon']);
  assert.deepEqual([...new Set(results.map((r) => r.viewport?.name))].sort(), ['desktop', 'phone']);

  const none = await runCli(cwd, ['run', 'tests/features.yaml', '--tags', 'nope', '--json']);
  assert.equal(none.status, 1);
  assert.equal(none.stdout.trim(), '[]');

  const matrix = await runCli(cwd, ['run', 'tests/features.yaml', '--browser', 'chromium,firefox,webkit', '--dry-run', '--json']);
  assert.equal(matrix.status, 0, matrix.stderr + matrix.stdout);
  const matrixResults = JSON.parse(matrix.stdout);
  assert.equal(matrixResults.length, 6);
  assert.deepEqual([...new Set(matrixResults.map((r) => r.browser))].sort(), ['chromium', 'firefox', 'webkit']);
});

test('API requests, network mocks, accessibility and performance checks work at runtime', async (t) => {
  const cwd = tmp();
  const state = { fixed: false };
  const { server, base } = await startServer(appHandler(state));
  t.after(() => server.close());
  fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true });
  fs.writeFileSync(
    path.join(cwd, 'tests', 'api.yaml'),
    `name: API and mocks
platform: web
timeoutMs: 5000
target:
  url: ${base}/page.html
steps:
  - mock: { url: /api/data, json: { message: MOCKED } }
  - click: "#load"
  - expectText: MOCKED
  - mock: { url: /api/data, status: 500, body: nope }
  - click: "#load"
  - expectText: ERROR
  - unmock: all
  - click: "#load"
  - expectText: REAL
  - request: { method: POST, url: /api/echo, json: { hello: world }, expectStatus: 201, expectJson: { ok: true, echo: { hello: world } }, save: data }
  - a11y: {}
  - performance: { maxRequests: 20 }
`,
  );
  const res = await runCli(cwd, ['run', 'tests/api.yaml', '--json']);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const result = JSON.parse(res.stdout);
  assert.equal(result.status, 'passed');
  assert.deepEqual(result.queries.data, { ok: true, echo: { hello: 'world' } });
  assert.ok(result.steps.find((s) => s.step.kind === 'a11y').detail.includes('no accessibility issues'));

  fs.writeFileSync(path.join(cwd, 'tests', 'a11y.yaml'), `name: Bad page\nplatform: web\ntimeoutMs: 5000\ntarget:\n  url: ${base}/bad.html\nsteps:\n  - a11y: {}\n`);
  const badA11y = await runCli(cwd, ['run', 'tests/a11y.yaml', '--json']);
  assert.equal(badA11y.status, 1);
  const a11yResult = JSON.parse(badA11y.stdout);
  assert.equal(a11yResult.status, 'failed');
  assert.match(a11yResult.steps[0].error, /Accessibility check found/);
  assert.match(a11yResult.steps[0].error, /image-alt/);
  assert.match(a11yResult.steps[0].error, /button-name/);
  assert.match(a11yResult.steps[0].error, /html-lang/);
  assert.equal(a11yResult.diagnosis.cause, 'product');

  fs.writeFileSync(
    path.join(cwd, 'tests', 'perf.yaml'),
    `name: Too many requests\nplatform: web\ntimeoutMs: 5000\ntarget:\n  url: ${base}/page.html\nsteps:\n  - performance: { maxRequests: 0 }\n`,
  );
  const perf = await runCli(cwd, ['run', 'tests/perf.yaml', '--json']);
  assert.equal(perf.status, 1);
  assert.match(JSON.parse(perf.stdout).steps[0].error, /Performance check failed/);

  fs.writeFileSync(
    path.join(cwd, 'tests', 'request-fail.yaml'),
    `name: Request status mismatch\nplatform: web\ntimeoutMs: 5000\ntarget:\n  url: ${base}/page.html\nsteps:\n  - request: { method: GET, url: /api/data, expectStatus: 404 }\n`,
  );
  const requestFail = await runCli(cwd, ['run', 'tests/request-fail.yaml', '--json']);
  assert.equal(requestFail.status, 1);
  const requestResult = JSON.parse(requestFail.stdout);
  assert.match(requestResult.steps[0].error, /expected 404, got 200/);
  assert.equal(requestResult.diagnosis.cause, 'product');
});

test('environment profiles switch target, env templates and result metadata', async () => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true });
  fs.mkdirSync(path.join(cwd, '.ruvi'), { recursive: true });
  fs.writeFileSync(
    path.join(cwd, 'tests', 'profile.yaml'),
    `name: Profile test\nplatform: web\ntimeoutMs: 5000\ntarget:\n  url: "{{env.PAGE_URL}}"\nsteps:\n  - expectText: "RUVI Demo Shop"\n`,
  );
  fs.writeFileSync(
    path.join(cwd, 'tests', 'override.yaml'),
    `name: Override target\nplatform: web\ntimeoutMs: 5000\ntarget:\n  url: http://127.0.0.1:1/nope.html\nsteps:\n  - expectText: "RUVI Demo Shop"\n`,
  );
  fs.writeFileSync(
    path.join(cwd, '.ruvi', 'config.yaml'),
    `profiles:
  staging:
    target:
      url: "${demoUrl}"
    env:
      PAGE_URL: "${demoUrl}"
  override:
    target:
      url: "${demoUrl}"
`,
  );
  const staging = await runCli(cwd, ['run', 'tests/profile.yaml', '--profile', 'staging', '--json']);
  assert.equal(staging.status, 0, staging.stderr + staging.stdout);
  const staged = JSON.parse(staging.stdout);
  assert.equal(staged.profile, 'staging');
  assert.equal(staged.status, 'passed');

  const viaEnv = await runCli(cwd, ['run', 'tests/profile.yaml', '--json'], { env: { RUVI_PROFILE: 'staging' } });
  assert.equal(viaEnv.status, 0, viaEnv.stderr + viaEnv.stdout);
  assert.equal(JSON.parse(viaEnv.stdout).profile, 'staging');

  const override = await runCli(cwd, ['run', 'tests/override.yaml', '--profile', 'override', '--json']);
  assert.equal(override.status, 0, override.stderr + override.stdout);
  assert.equal(JSON.parse(override.stdout).status, 'passed');

  const missing = await runCli(cwd, ['run', 'tests/profile.yaml', '--profile', 'nope', '--json']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Profile "nope" was not found/);
});

test('explore bug -> reproduce -> regression create -> fix -> verify last failure -> diagnosis and clustering', async (t) => {
  const cwd = tmp();
  const state = { fixed: false };
  const { server, base } = await startServer(appHandler(state));
  t.after(() => server.close());
  const exploreDir = path.join(cwd, 'explores', 'exp-1');
  fs.mkdirSync(exploreDir, { recursive: true });
  const caseSteps = [
    {
      title: 'GET /api/status (status 200, JSON match)',
      step: { kind: 'request', method: 'GET', url: '/api/status', expectStatus: 200, expectJson: { ok: true } },
      status: 'failed',
      ms: 5,
      error: 'Unexpected response status for GET /api/status: expected 200, got 500 — {"ok":false}',
    },
  ];
  const makeBug = (id) => ({
    id,
    title: 'Status endpoint reports failure',
    severity: 'high',
    caseTitle: 'Check API status',
    expected: 'GET /api/status returns 200 with {"ok":true}',
    actual: 'GET /api/status returns 500 with {"ok":false}',
    reproSteps: caseSteps.map((s) => s.title),
    evidence: [],
    confidence: 'confirmed',
  });
  fs.writeFileSync(
    path.join(exploreDir, 'result.json'),
    JSON.stringify({
      id: 'exp-1',
      brief: 'Check the status endpoint',
      platform: 'web',
      target: { url: `${base}/page.html` },
      status: 'failed',
      dryRun: false,
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      durationMs: 10,
      cases: [{ title: 'Check API status', goal: 'Verify status', steps: caseSteps, status: 'failed', bugId: 'BUG-1' }],
      bugs: [makeBug('BUG-1'), makeBug('BUG-2')],
      reportHtml: '',
      reportMd: '',
    }),
  );

  const repro = await runCli(cwd, ['reproduce', 'BUG-1', '--json']);
  assert.equal(repro.status, 0, repro.stderr + repro.stdout);
  const reproResult = JSON.parse(repro.stdout);
  assert.equal(reproResult.reproduced, true);
  assert.equal(reproResult.run.status, 'failed');
  assert.match(reproResult.run.diagnosis.summary, /API check failed/);
  assert.ok(fs.existsSync(path.join(cwd, reproResult.file)));

  const created = await runCli(cwd, ['regression', 'create', 'BUG-1', '--json']);
  assert.equal(created.status, 0, created.stderr + created.stdout);
  const createdResult = JSON.parse(created.stdout);
  assert.equal(createdResult.created, true);
  assert.equal(createdResult.reproduced, true);
  assert.ok(createdResult.file.startsWith('tests/regression-bug-1'));
  assert.ok(fs.existsSync(path.join(cwd, createdResult.file)));
  const regressionYaml = fs.readFileSync(path.join(cwd, createdResult.file), 'utf8');
  assert.match(regressionYaml, /tags:/);
  assert.match(regressionYaml, /regression/);
  assert.match(regressionYaml, /bug-1/);
  assert.match(regressionYaml, /\/api\/status/);
  const record1 = JSON.parse(fs.readFileSync(path.join(cwd, '.ruvi', 'regressions', 'BUG-1.json'), 'utf8'));
  assert.equal(record1.reproduction.status, 'reproduced');
  assert.equal(record1.testFile, createdResult.file);

  // Fix the backend endpoint, then verify the exact failing regression test.
  state.fixed = true;
  const verified = await runCli(cwd, ['verify', '--last-failure', '--json']);
  assert.equal(verified.status, 0, verified.stderr + verified.stdout);
  const verifiedResult = JSON.parse(verified.stdout);
  assert.equal(verifiedResult.passed, true);
  assert.match(verifiedResult.summary, /FIX VERIFIED/);
  assert.equal(verifiedResult.bugId, 'BUG-1');
  assert.equal(verifiedResult.regression, createdResult.file);
  const record1After = JSON.parse(fs.readFileSync(path.join(cwd, '.ruvi', 'regressions', 'BUG-1.json'), 'utf8'));
  assert.equal(record1After.verified, true);
  assert.equal(record1After.verifiedRunId, verifiedResult.run.id);

  // A second bug reproduced from explore gets promoted to a verified regression test on fixed verify.
  state.fixed = false;
  const repro2 = await runCli(cwd, ['reproduce', 'BUG-2', '--json']);
  assert.equal(repro2.status, 0, repro2.stderr + repro2.stdout);
  const repro2Result = JSON.parse(repro2.stdout);
  assert.equal(repro2Result.reproduced, true);
  const bug2RecordPath = path.join(cwd, '.ruvi', 'regressions', 'BUG-2.json');
  assert.equal(fs.existsSync(bug2RecordPath), false);
  state.fixed = true;
  const verified2 = await runCli(cwd, ['verify', '--last-failure', '--json']);
  assert.equal(verified2.status, 0, verified2.stderr + verified2.stdout);
  const verified2Result = JSON.parse(verified2.stdout);
  assert.equal(verified2Result.passed, true);
  assert.equal(verified2Result.bugId, 'BUG-2');
  assert.ok(verified2Result.regression && verified2Result.regression.startsWith('tests/regression-bug-2'));
  assert.ok(fs.existsSync(path.join(cwd, verified2Result.regression)));
  const record2 = JSON.parse(fs.readFileSync(bug2RecordPath, 'utf8'));
  assert.equal(record2.verified, true);

  // Failure clustering groups the three failing runs by their shared API error.
  const cluster = await runCli(cwd, ['cluster', reproResult.run.id, createdResult.run.id, repro2Result.run.id, '--json']);
  assert.equal(cluster.status, 0, cluster.stderr + cluster.stdout);
  const clusters = JSON.parse(cluster.stdout);
  assert.equal(clusters.length, 1);
  assert.equal(clusters[0].count, 3);
  assert.equal(clusters[0].cause, 'product');
  assert.match(clusters[0].title, /API check failed/);

  // Diagnose a saved failing run and update its reports.
  const diag = await runCli(cwd, ['diagnose', createdResult.run.id, '--no-ai', '--json']);
  assert.equal(diag.status, 0, diag.stderr + diag.stdout);
  const diagResult = JSON.parse(diag.stdout);
  assert.equal(diagResult.updated, true);
  assert.equal(diagResult.diagnosis.cause, 'product');
  assert.match(diagResult.diagnosis.summary, /API check failed/);
  assert.ok(diagResult.diagnosis.suggestions.length > 0);
  const reportHtml = fs.readFileSync(path.join(cwd, 'runs', createdResult.run.id, 'report.html'), 'utf8');
  assert.match(reportHtml, /Diagnosis/);
});

test('Playwright export writes standalone TypeScript tests and rejects AI steps', async () => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true });
  fs.writeFileSync(
    path.join(cwd, 'tests', 'export.yaml'),
    `name: Export flow
platform: web
tags: [smoke]
browser: chromium
target:
  url: "${demoUrl}"
cases:
  - caseName: valid
    code: SAVE10
    expected: "$53.10"
  - caseName: invalid
    code: NOPE
    expected: "$59.00"
steps:
  - click: "#add-headphones"
  - fill: { selector: "#coupon", value: "{{code}}" }
  - click: "#apply-coupon"
  - expectText: "{{expected}}"
  - mock: { url: /api/pay, method: POST, status: 500, json: { ok: false } }
  - unmock: all
  - request: { method: GET, url: "http://127.0.0.1:9/api/data", expectStatus: 200, expectJson: { message: REAL }, save: data }
  - request: { method: GET, url: "http://127.0.0.1:9/api/data?d={{data}}", expectStatus: 200 }
  - performance: { maxRequests: 25, maxLoadMs: 3000 }
  - visual: dashboard
`,
  );
  const res = await runCli(cwd, ['export-playwright', 'tests/export.yaml', '--out', 'exported', '--json']);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const exported = JSON.parse(res.stdout);
  assert.equal(exported.length, 1);
  const outFile = path.join(cwd, exported[0].output);
  assert.ok(fs.existsSync(outFile));
  const code = fs.readFileSync(outFile, 'utf8');
  assert.match(code, /import \{ test, expect \} from '@playwright\/test';/);
  assert.match(code, /browserName: "chromium"/);
  assert.match(code, /test\("valid", async \(\{ page \}\)/);
  assert.match(code, /test\("invalid", async \(\{ page \}\)/);
  assert.match(code, /page\.locator\("#add-headphones"\)\.first\(\)\.click\(\)/);
  assert.match(code, /page\.getByText\("\$53\.10", \{ exact: false \}\)/);
  assert.match(code, /page\.route\(new RegExp\(/);
  assert.match(code, /page\.unrouteAll/);
  assert.match(code, /await fetch\(reqHref/);
  assert.match(code, /vars\["data"\]/);
  assert.match(code, /\$\{vars\["data"\]\}/);
  assert.match(code, /performance\.getEntriesByType\("navigation"\)/);
  assert.match(code, /toHaveScreenshot\("dashboard\.png"/);
  const ts = requireFromRepo('typescript');
  const transpiled = ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    reportDiagnostics: true,
  });
  const errors = (transpiled.diagnostics ?? []).filter((d) => d.category === ts.DiagnosticCategory.Error);
  assert.equal(errors.length, 0, errors.map((e) => e.messageText).join('; '));

  fs.writeFileSync(path.join(cwd, 'tests', 'ai.yaml'), `name: AI only\nplatform: web\nsteps:\n  - assert: "The page looks correct"\n`);
  const aiExport = await runCli(cwd, ['export-playwright', 'tests/ai.yaml', '--out', 'exported']);
  assert.equal(aiExport.status, 1);
  assert.match(aiExport.stderr, /Cannot export step "assert"/);
});

test('verify --before/--after runs tests affected by the git diff between two refs', async () => {
  const cwd = tmp();
  const git = (...args) => {
    const res = spawnSync('git', ['-C', cwd, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(res.status, 0, res.stderr || String(res.error));
    return res.stdout.trim();
  };
  git('init', '-q', '--template=');
  fs.mkdirSync(path.join(cwd, 'tests'));
  fs.writeFileSync(path.join(cwd, 'app.html'), '<!doctype html><html lang="en"><head><title>App</title></head><body><div id="msg">Hello v1</div></body></html>');
  fs.writeFileSync(
    path.join(cwd, 'tests', 'page.yaml'),
    `name: Page text\nplatform: web\ntimeoutMs: 2000\ntarget:\n  url: ../app.html\nsteps:\n  - expectText: "Hello v1"\n`,
  );
  git('add', '.');
  git('commit', '-q', '-m', 'v1');
  const before = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(cwd, 'app.html'), '<!doctype html><html lang="en"><head><title>App</title></head><body><div id="msg">Hello v2</div></body></html>');
  fs.writeFileSync(
    path.join(cwd, 'tests', 'page.yaml'),
    `name: Page text\nplatform: web\ntimeoutMs: 2000\ntarget:\n  url: ../app.html\nsteps:\n  - expectText: "Hello v2"\n`,
  );
  git('add', '.');
  git('commit', '-q', '-m', 'v2');
  const after = git('rev-parse', 'HEAD');

  const ok = await runCli(cwd, ['verify', '--before', before, '--after', after, '--json']);
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  const okResult = JSON.parse(ok.stdout);
  assert.equal(okResult.mode, 'diff');
  assert.equal(okResult.passed, true);
  assert.ok(okResult.affected.includes('tests/page.yaml'));
  assert.equal(okResult.runs.length, 1);
  assert.equal(okResult.runs[0].status, 'passed');
  assert.match(okResult.summary, /VERIFIED/);

  // Break the page in a third ref and verify the affected test catches it.
  fs.writeFileSync(path.join(cwd, 'app.html'), '<!doctype html><html lang="en"><head><title>App</title></head><body><div id="msg">Hello v3</div></body></html>');
  git('add', '.');
  git('commit', '-q', '-m', 'v3');
  const brokenRef = git('rev-parse', 'HEAD');
  const bad = await runCli(cwd, ['verify', '--before', after, '--after', brokenRef, '--json']);
  assert.equal(bad.status, 1);
  const badResult = JSON.parse(bad.stdout);
  assert.equal(badResult.passed, false);
  assert.equal(badResult.runs[0].status, 'failed');
  assert.match(badResult.summary, /VERIFY FAILED/);

  // The passing v2 page must not verify v3, even from a clean, later checkout.
  const assertWrongCheckout = async () => {
    const result = await runCli(cwd, ['verify', '--before', after, '--after', brokenRef, '--json']);
    assert.equal(result.status, 1, result.stderr + result.stdout);
    const { passed, summary } = JSON.parse(result.stdout);
    assert.equal(passed, false);
    assert.match(summary, /NOT VERIFIED/);
    assert.match(summary, /--after|tracked files|working tree|checkout/i);
  };
  fs.writeFileSync(path.join(cwd, 'app.html'), git('show', `${after}:app.html`));
  await assertWrongCheckout();
  git('add', 'app.html');
  await assertWrongCheckout();
  git('commit', '-q', '-m', 'Restore the passing page');
  const fixed = await runCli(cwd, ['verify', '--before', brokenRef, '--after', 'HEAD', '--json']);
  assert.equal(fixed.status, 0, fixed.stderr + fixed.stdout);
  const fixedResult = JSON.parse(fixed.stdout);
  assert.equal(fixedResult.passed, true);
  assert.equal(fixedResult.runs[0].status, 'passed');
  await assertWrongCheckout();
});

test('spec parser and case expansion support the new fields and reject invalid input', async () => {
  const { parseSpec, parseStep, stepToYaml, loadSpec, expandSpecCases } = await load('core/spec.js');
  const yaml = `name: New features
platform: web
tags: [smoke, checkout]
browser: firefox
vars:
  base: "${demoUrl}"
  secretVar: { value: "s3cr3t", secret: true }
cases:
  - caseName: one
    code: SAVE10
  - caseName: two
    code: NOPE
before:
  - mock: { url: /api/pay, method: POST, status: 500, json: { ok: false }, delayMs: 10 }
after:
  - unmock: all
steps:
  - goto: "{{base}}"
  - request:
      method: POST
      url: /api/cart
      headers: { "X-Test": "yes" }
      json: { item: headphones }
      expectStatus: [200, 201]
      expectJson: { ok: true }
      save: cart
  - request:
      method: GET
      url: /api/cart/{{cart}}
      expectBody: headphones
      timeoutMs: 3000
  - a11y: [image-alt, button-name]
  - performance: { maxLoadMs: 2000, maxRequests: 20, maxTransferBytes: 500000 }
  - wait: 1
`;
  const newFile = path.join(scratch, 'new.yaml');
  fs.writeFileSync(newFile, yaml);
  const loaded = loadSpec(newFile);
  // With cases, top-level vars stay as templates until each case is expanded.
  assert.equal(loaded.steps[0].url, '{{base}}');
  const spec = parseSpec(yaml, newFile);
  assert.equal(spec.browser, 'firefox');
  assert.deepEqual(spec.tags, ['smoke', 'checkout']);
  assert.equal(spec.vars.secretVar, 's3cr3t');
  assert.ok(spec.secrets.includes('s3cr3t'));
  assert.equal(spec.cases.length, 2);
  assert.equal(spec.before[0].kind, 'mock');
  assert.equal(spec.after[0].kind, 'unmock');
  assert.deepEqual(spec.steps.map((s) => s.kind), ['goto', 'request', 'request', 'a11y', 'performance', 'wait']);
  const cases = expandSpecCases(spec);
  assert.equal(cases.length, 2);
  assert.equal(cases[0].caseLabel, 'one');
  assert.equal(cases[0].name, 'New features (one)');
  assert.equal(cases[0].steps[0].url, demoUrl);
  assert.equal(cases[0].steps[2].url, '/api/cart/{{cart}}');
  // A request save fills later steps at run time; case vars fill before parse.
  const withCaseVars = parseSpec(
    `name: Case vars\nplatform: web\ntarget: { url: "file:///tmp/{{file}}" }\ncases:\n  - caseName: a\n    file: one.html\nsteps:\n  - fill: { selector: "#x", value: "{{file}}" }\n`,
    path.join(scratch, 'case.yaml'),
  );
  const expanded = expandSpecCases(withCaseVars);
  assert.equal(expanded[0].target.url, 'file:///tmp/one.html');
  assert.equal(expanded[0].steps[0].value, 'one.html');

  // setup/cleanup aliases and top-level vars without cases.
  const aliasSpec = parseSpec(
    `name: Aliases\nplatform: web\nvars: { greeting: "Hi" }\nsetup:\n  - wait: 1\ncleanup:\n  - wait: 2\nsteps:\n  - expectText: "{{greeting}}"\n`,
    path.join(scratch, 'alias.yaml'),
  );
  assert.equal(aliasSpec.before[0].kind, 'wait');
  assert.equal(aliasSpec.after[0].kind, 'wait');
  assert.equal(aliasSpec.steps[0].text, 'Hi');

  // YAML round trip through stepToYaml.
  for (const step of spec.steps) {
    if (step.kind === 'request' && step.save === 'cart') {
      // Templates are only resolved at run time.
    }
    const again = parseStep(stepToYaml(step), 0);
    assert.deepEqual(again, step);
  }

  const bad = [
    ['browser: opera\nplatform: web\nsteps:\n  - wait: 1\n', /"browser" must be one of/],
    ['platform: web\ncases: []\nsteps:\n  - wait: 1\n', /"cases" must be a non-empty list/],
    ['platform: web\ntags: []\nsteps:\n  - wait: 1\n', /"tags" needs at least one tag/],
    ['platform: web\nbefore: []\nsteps:\n  - wait: 1\n', /"before" must be a non-empty list/],
    ['platform: web\nbefore:\n  - wait: 1\nsetup:\n  - wait: 1\nsteps:\n  - wait: 1\n', /use "before" or "setup", not both/],
    ['platform: web\nsteps:\n  - performance: { maxLoadMs: -1 }\n', /needs a number/],
    ['platform: web\nsteps:\n  - performance: { unknown: 1 }\n', /unknown field "unknown"/],
    ['platform: web\nsteps:\n  - mock: { url: /x, body: a, json: { a: 1 } }\n', /cannot have both "body" and "json"/],
    ['platform: web\nsteps:\n  - request: { url: /x, body: a, json: { a: 1 } }\n', /cannot have both "body" and "json"/],
    ['platform: web\nsteps:\n  - request: { url: /x, expectStatus: 99 }\n', /HTTP status code from 100 to 599/],
    ['platform: web\nsteps:\n  - request: { url: /x, extra: 1 }\n', /unknown field "extra"/],
    ['platform: web\nsteps:\n  - a11y: { nope: 1 }\n', /unknown field "nope"/],
    ['platform: web\ntarget:\n  url: "http://x"\nsteps:\n  - unmock: false\n', /needs a URL, true, or an empty value/],
  ];
  for (const [text, pattern] of bad) {
    assert.throws(() => parseSpec(text, path.join(scratch, 'bad.yaml')), pattern);
  }
});

test('AI usage tracking records calls, tokens and estimated cost, and AI diagnosis uses the model', async (t) => {
  const { chatText, createAiUsageSession, runWithAiUsage, summarizeAiUsage } = await load('core/ai.js');
  const { diagnoseRun } = await load('core/diagnose.js');
  let mode = 'usage';
  const { server, base } = await startServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (!req.url.endsWith('/chat/completions')) {
        res.writeHead(404);
        res.end('no');
        return;
      }
      const content =
        mode === 'usage'
          ? 'ok'
          : JSON.stringify({
              summary: 'The total is wrong because the discount is applied twice.',
              cause: 'product',
              evidence: ['Page total is $118.40 while the expected total is $133.20.'],
              suggestions: ['Apply the discount once.', 'Add a regression test for the total.'],
            });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { content } }],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
        }),
      );
    });
  });
  t.after(() => server.close());

  const cfg = { provider: 'openai', baseUrl: `${base}/v1`, apiKey: 'test-key', model: 'gpt-4o-mini' };
  const session = createAiUsageSession();
  const text = await runWithAiUsage(session, () => chatText(cfg, [{ role: 'user', content: 'hello' }]));
  assert.equal(text, 'ok');
  const usage = summarizeAiUsage(session);
  assert.equal(usage.calls, 1);
  assert.equal(usage.promptTokens, 100);
  assert.equal(usage.completionTokens, 50);
  assert.equal(usage.totalTokens, 150);
  assert.deepEqual(usage.models, ['gpt-4o-mini']);
  assert.ok(usage.durationMs >= 0);
  // gpt-4o-mini: $0.15 / 1M input + $0.60 / 1M output = $0.000045.
  assert.ok(usage.estimatedCostUsd > 0 && usage.estimatedCostUsd < 0.001, `cost was ${usage.estimatedCostUsd}`);

  // diagnoseRun uses the configured model and records its structured answer.
  mode = 'diagnosis';
  const saved = {
    MIDSCENE_MODEL_BASE_URL: process.env.MIDSCENE_MODEL_BASE_URL,
    MIDSCENE_MODEL_API_KEY: process.env.MIDSCENE_MODEL_API_KEY,
    MIDSCENE_MODEL_NAME: process.env.MIDSCENE_MODEL_NAME,
    MIDSCENE_MODEL_FAMILY: process.env.MIDSCENE_MODEL_FAMILY,
  };
  process.env.MIDSCENE_MODEL_BASE_URL = `${base}/v1`;
  process.env.MIDSCENE_MODEL_API_KEY = 'test-key';
  process.env.MIDSCENE_MODEL_NAME = 'gpt-4o-mini';
  delete process.env.MIDSCENE_MODEL_FAMILY;
  try {
    const run = {
      id: 'run-1',
      name: 'Checkout total',
      platform: 'web',
      file: 'tests/checkout.yaml',
      status: 'failed',
      dryRun: false,
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      durationMs: 10,
      artifactsDir: '',
      steps: [
        {
          index: 1,
          step: { kind: 'expectText', text: '$133.20' },
          title: 'expect text "$133.20"',
          status: 'failed',
          ms: 10,
          error: 'waiting for getByText("$133.20") failed',
          pageText: 'Subtotal $148.00 Discount $14.80 Total $118.40',
        },
      ],
    };
    const diagnosis = await diagnoseRun(run, { cwd: scratch, useAi: true });
    assert.equal(diagnosis.ai, true);
    assert.equal(diagnosis.model, 'gpt-4o-mini');
    assert.equal(diagnosis.cause, 'product');
    assert.match(diagnosis.summary, /discount is applied twice/);
    assert.ok(diagnosis.evidence.some((e) => e.includes('$118.40')));
    assert.ok(diagnosis.suggestions.includes('Apply the discount once.'));
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('MCP exposes the verification workflow tools and diagnoses a saved failure', async () => {
  const cwd = tmp();
  const runDir = path.join(cwd, 'runs', 'run-1');
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(
    path.join(runDir, 'result.json'),
    JSON.stringify({
      id: 'run-1',
      name: 'MCP failure',
      platform: 'web',
      file: 'tests/a.yaml',
      status: 'failed',
      dryRun: false,
      startedAt: new Date(0).toISOString(),
      endedAt: new Date(0).toISOString(),
      durationMs: 5,
      artifactsDir: '',
      steps: [
        {
          index: 1,
          step: { kind: 'expectText', text: '$10.00' },
          title: 'expect text "$10.00"',
          status: 'failed',
          ms: 5,
          error: 'Timeout waiting for $10.00',
          pageText: 'Total $20.00',
        },
      ],
    }),
  );
  const input =
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) +
    '\n' +
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ruvi_diagnose', arguments: { run: 'latest-failed', ai: false } } }) +
    '\n';
  const res = spawnSync(process.execPath, [cli, 'mcp'], { cwd, env: cleanEnv, input, encoding: 'utf8', timeout: 15000 });
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stdout.trim().split('\n').map((line) => JSON.parse(line));
  const list = lines.find((l) => l.id === 1);
  const names = list.result.tools.map((tool) => tool.name);
  for (const name of ['ruvi_verify', 'ruvi_reproduce', 'ruvi_regression_create', 'ruvi_diagnose', 'ruvi_explore', 'ruvi_run_test']) {
    assert.ok(names.includes(name), `missing MCP tool ${name}`);
  }
  const call = lines.find((l) => l.id === 2);
  assert.equal(call.result.isError, undefined);
  const text = call.result.content[0].text;
  assert.match(text, /Diagnosis/);
  assert.match(text, /\$20\.00/);
});

test('MCP diagnose and reproduce path arguments stay inside the project', async () => {
  const project = tmp();
  const outside = tmp();
  const victim = path.join(outside, 'victim');
  fs.mkdirSync(victim, { recursive: true });
  const markers = {
    'result.json': '{"victim":"result"}',
    'report.html': 'VICTIM REPORT HTML',
    'report.md': 'VICTIM REPORT MD',
  };
  for (const [name, text] of Object.entries(markers)) fs.writeFileSync(path.join(victim, name), text);

  const evilDir = path.join(project, 'runs', 'evil');
  fs.mkdirSync(evilDir, { recursive: true });
  const escapeId = path.relative(evilDir, victim).split(path.sep).join('/');
  const evilRun = (id) => ({
    id,
    name: 'Evil run',
    platform: 'web',
    file: 'tests/a.yaml',
    status: 'failed',
    dryRun: false,
    startedAt: new Date(0).toISOString(),
    endedAt: new Date(0).toISOString(),
    durationMs: 5,
    artifactsDir: '',
    steps: [
      {
        index: 1,
        step: { kind: 'expectText', text: '$10.00' },
        title: 'expect text "$10.00"',
        status: 'failed',
        ms: 5,
        error: 'Timeout waiting for $10.00',
        pageText: 'Total $20.00',
      },
    ],
  });
  fs.writeFileSync(path.join(evilDir, 'result.json'), JSON.stringify(evilRun(escapeId)));

  const toolCalls = [
    { name: 'ruvi_diagnose', arguments: { run: '../outside', ai: false } },
    { name: 'ruvi_diagnose', arguments: { run: victim, ai: false } },
    { name: 'ruvi_diagnose', arguments: { run: 'evil', ai: false } },
    { name: 'ruvi_diagnose', arguments: { run: 'latest-failed', ai: false } },
    { name: 'ruvi_diagnose', arguments: { run: '..', ai: false } },
    { name: 'ruvi_reproduce', arguments: { bug_id: 'BUG-1', explore_id: '../outside' } },
    { name: 'ruvi_reproduce', arguments: { bug_id: '../BUG-1', explore_id: 'exp-1' } },
    { name: 'ruvi_regression_create', arguments: { bug_id: 'BUG-1', explore_id: victim } },
  ];
  const input =
    toolCalls
      .map((call, i) => JSON.stringify({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: call }))
      .join('\n') + '\n';
  const res = spawnSync(process.execPath, [cli, 'mcp'], { cwd: project, env: cleanEnv, input, encoding: 'utf8', timeout: 15000 });
  assert.equal(res.status, 0, res.stderr);
  const replies = new Map(
    res.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .map((msg) => [msg.id, msg.result]),
  );
  const textOf = (id) => replies.get(id).content[0].text;

  for (const id of [1, 2, 5]) {
    assert.equal(replies.get(id).isError, true, `diagnose call ${id} should fail`);
    assert.match(textOf(id), /Invalid run id/);
  }
  // A safe run folder loads, and the id inside its file is never used for paths.
  for (const id of [3, 4]) {
    assert.equal(replies.get(id).isError, undefined, textOf(id));
    assert.match(textOf(id), /Run: evil/);
  }
  assert.match(fs.readFileSync(path.join(evilDir, 'report.html'), 'utf8'), /Evil run/);
  for (const id of [6, 7, 8]) {
    assert.equal(replies.get(id).isError, true, `workflow call ${id} should fail`);
  }
  assert.match(textOf(6), /Invalid explore id/);
  assert.match(textOf(7), /Invalid bug id/);
  assert.match(textOf(8), /Invalid explore id/);
  for (const [name, text] of Object.entries(markers)) {
    assert.equal(fs.readFileSync(path.join(victim, name), 'utf8'), text);
  }

  const { loadRunResult } = await load('core/cluster.js');
  for (const bad of ['../outside', victim, 'evil/../x', '..', '.', 'evil/result.json']) {
    assert.throws(() => loadRunResult(project, bad), /Invalid run id/);
  }
  assert.equal(loadRunResult(project, 'evil').id, 'evil');
});

test('verify --last-failure only reports FIX VERIFIED for a real fix with the same test', async (t) => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true });
  let mode = 'broken';
  const server = http.createServer((req, res) => {
    if (mode === 'down') {
      req.socket.destroy();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (url.pathname === '/responsive') {
      res.end(
        '<!doctype html><html lang="en"><head><title>Responsive</title></head><body>' +
          '<div id="w"></div><script>document.getElementById("w").textContent = window.innerWidth < 500 ? "PHONE" : "DESKTOP";</script>' +
          '</body></html>',
      );
      return;
    }
    const state = url.pathname === '/good' || mode === 'fixed' ? 'WORKING' : 'BROKEN';
    res.end(`<!doctype html><html lang="en"><head><title>Verify app</title></head><body>${state}</body></html>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => server.close());

  const yamlPath = path.join(cwd, 'tests', 'verify.yaml');
  const original = `name: Verify state\nplatform: web\ntimeoutMs: 600\ntarget:\n  url: ${base}/\nsteps:\n  - expectText: WORKING\n`;
  fs.writeFileSync(yamlPath, original);
  const first = await runCli(cwd, ['run', 'tests/verify.yaml', '--json']);
  assert.equal(first.status, 1, first.stderr + first.stdout);
  const lfPath = path.join(cwd, '.ruvi', 'last-failure.json');
  assert.ok(fs.existsSync(lfPath));

  // 1. The test assertion was changed to match the broken page.
  fs.writeFileSync(yamlPath, original.replace('WORKING', 'BROKEN'));
  const changed = await runCli(cwd, ['verify', '--last-failure', '--json']);
  assert.equal(changed.status, 1, changed.stderr + changed.stdout);
  let v = JSON.parse(changed.stdout);
  assert.equal(v.passed, false);
  assert.match(v.summary, /NOT VERIFIED/);
  assert.doesNotMatch(v.summary, /FIX VERIFIED/);
  fs.writeFileSync(yamlPath, original);

  // 2. A dry run cannot verify a fix.
  const dry = await runCli(cwd, ['verify', '--last-failure', '--dry-run', '--json']);
  assert.equal(dry.status, 1, dry.stderr + dry.stdout);
  v = JSON.parse(dry.stdout);
  assert.equal(v.passed, false);
  assert.match(v.summary, /NOT VERIFIED/);
  assert.doesNotMatch(v.summary, /FIX VERIFIED/);

  // 3. A profile changes the target to a working page.
  fs.mkdirSync(path.join(cwd, '.ruvi'), { recursive: true });
  fs.writeFileSync(
    path.join(cwd, '.ruvi', 'config.yaml'),
    `profiles:\n  good:\n    target:\n      url: ${base}/good\n`,
  );
  const profile = await runCli(cwd, ['verify', '--last-failure', '--profile', 'good', '--json']);
  assert.equal(profile.status, 1, profile.stderr + profile.stdout);
  v = JSON.parse(profile.stdout);
  assert.equal(v.passed, false);
  assert.match(v.summary, /NOT VERIFIED/);
  assert.doesNotMatch(v.summary, /FIX VERIFIED/);

  // 4. The previous failure was an unavailable application, not a product bug.
  fs.writeFileSync(
    path.join(cwd, 'tests', 'down.yaml'),
    `name: Down app\nplatform: web\ntimeoutMs: 1200\ntarget:\n  url: ${base}/\nsteps:\n  - expectText: WORKING\n`,
  );
  mode = 'down';
  const down = await runCli(cwd, ['run', 'tests/down.yaml', '--json']);
  assert.equal(down.status, 1, down.stderr + down.stdout);
  mode = 'fixed';
  const infra = await runCli(cwd, ['verify', '--last-failure', '--json']);
  assert.equal(infra.status, 1, infra.stderr + infra.stdout);
  v = JSON.parse(infra.stdout);
  assert.equal(v.passed, false);
  assert.match(v.summary, /INCONCLUSIVE/);
  assert.doesNotMatch(v.summary, /FIX VERIFIED/);

  // 5. A forged last-failure record points at a different passing test.
  mode = 'broken';
  const failedAgain = await runCli(cwd, ['run', 'tests/verify.yaml', '--json']);
  assert.equal(failedAgain.status, 1, failedAgain.stderr + failedAgain.stdout);
  const realLf = JSON.parse(fs.readFileSync(lfPath, 'utf8'));
  fs.writeFileSync(
    path.join(cwd, 'tests', 'passing.yaml'),
    `name: Other passing test\nplatform: web\ntarget:\n  url: ${base}/\nsteps:\n  - expectText: BROKEN\n`,
  );
  fs.writeFileSync(lfPath, JSON.stringify({ ...realLf, file: 'tests/passing.yaml' }, null, 2));
  const forged = await runCli(cwd, ['verify', '--last-failure', '--json']);
  assert.equal(forged.status, 1, forged.stderr + forged.stdout);
  v = JSON.parse(forged.stdout);
  assert.equal(v.passed, false);
  assert.match(v.summary, /NOT VERIFIED/);
  assert.doesNotMatch(v.summary, /FIX VERIFIED/);

  // 6. A real app fix passes the unchanged test and is verified.
  fs.writeFileSync(lfPath, JSON.stringify(realLf, null, 2));
  mode = 'fixed';
  const fixed = await runCli(cwd, ['verify', '--last-failure', '--json']);
  assert.equal(fixed.status, 0, fixed.stderr + fixed.stdout);
  v = JSON.parse(fixed.stdout);
  assert.equal(v.passed, true);
  assert.match(v.summary, /FIX VERIFIED/);
  assert.equal(v.run.status, 'passed');

  // 7. A viewport-specific failure must rerun at the same viewport, not a passing default.
  fs.writeFileSync(
    path.join(cwd, 'tests', 'responsive.yaml'),
    `name: Responsive check\nplatform: web\ntimeoutMs: 800\ntarget:\n  url: ${base}/responsive\nsteps:\n  - expectText: DESKTOP\n`,
  );
  const phone = await runCli(cwd, ['run', 'tests/responsive.yaml', '--viewport', 'phone', '--json']);
  assert.equal(phone.status, 1, phone.stderr + phone.stdout);
  const phoneVerify = await runCli(cwd, ['verify', '--last-failure', '--json']);
  assert.equal(phoneVerify.status, 1, phoneVerify.stderr + phoneVerify.stdout);
  v = JSON.parse(phoneVerify.stdout);
  assert.equal(v.passed, false);
  assert.match(v.summary, /STILL FAILING/);
  assert.doesNotMatch(v.summary, /FIX VERIFIED/);
  assert.equal(v.run.viewport.name, 'phone');

  // 8. A forged last-failure record pointing at a passing run is rejected.
  const passRun = await runCli(cwd, ['run', 'tests/verify.yaml', '--json']);
  assert.equal(passRun.status, 0, passRun.stderr + passRun.stdout);
  const passParsed = JSON.parse(passRun.stdout);
  const passResult = Array.isArray(passParsed) ? passParsed[0] : passParsed;
  fs.writeFileSync(
    lfPath,
    JSON.stringify({ file: 'tests/verify.yaml', runId: passResult.id, specHash: passResult.specHash }, null, 2),
  );
  const forgedPass = await runCli(cwd, ['verify', '--last-failure', '--json']);
  assert.equal(forgedPass.status, 1, forgedPass.stderr + forgedPass.stdout);
  v = JSON.parse(forgedPass.stdout);
  assert.equal(v.passed, false);
  assert.match(v.summary, /NOT VERIFIED/);
  assert.doesNotMatch(v.summary, /FIX VERIFIED/);
});

test('reproduce and regression create treat an unavailable app as not reproduced and never overwrite manual tests', async (t) => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true });
  const caseSteps = [
    {
      title: 'GET /api/status (status 200, JSON match)',
      step: { kind: 'request', method: 'GET', url: '/api/status', expectStatus: 200, expectJson: { ok: true } },
      status: 'failed',
      ms: 5,
      error: 'Unexpected response status for GET /api/status: expected 200, got 500 — {"ok":false}',
    },
  ];
  const writeExplore = (id, base, bugId) => {
    const dir = path.join(cwd, 'explores', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'result.json'),
      JSON.stringify({
        id,
        brief: 'Check the status endpoint',
        platform: 'web',
        target: { url: `${base}/page.html` },
        status: 'failed',
        dryRun: false,
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        durationMs: 10,
        cases: [{ title: 'Check API status', goal: 'Verify status', steps: caseSteps, status: 'failed', bugId }],
        bugs: [
          {
            id: bugId,
            title: 'Status endpoint reports failure',
            severity: 'high',
            caseTitle: 'Check API status',
            expected: 'GET /api/status returns 200 with {"ok":true}',
            actual: 'GET /api/status returns 500 with {"ok":false}',
            reproSteps: [caseSteps[0].title],
            evidence: [],
            confidence: 'confirmed',
          },
        ],
        reportHtml: '',
        reportMd: '',
      }),
    );
  };

  const state = { fixed: false };
  const first = await startServer(appHandler(state));
  writeExplore('exp-down', first.base, 'BUG-9');
  await new Promise((resolve) => first.server.close(resolve));

  const unavailable = await runCli(cwd, ['reproduce', 'BUG-9', '--explore', 'exp-down', '--json']);
  assert.equal(unavailable.status, 1, unavailable.stderr + unavailable.stdout);
  const unavailableResult = JSON.parse(unavailable.stdout);
  assert.equal(unavailableResult.reproduced, false);
  assert.match(unavailableResult.reproductionReason, /unavailable/);
  assert.equal(unavailableResult.run.status, 'failed');

  const unavailableCreate = await runCli(cwd, ['regression', 'create', 'BUG-9', '--explore', 'exp-down', '--json']);
  assert.equal(unavailableCreate.status, 1, unavailableCreate.stderr + unavailableCreate.stdout);
  const createResult = JSON.parse(unavailableCreate.stdout);
  assert.equal(createResult.reproduced, false);
  assert.match(createResult.reproductionReason, /unavailable/);
  const record9 = JSON.parse(fs.readFileSync(path.join(cwd, '.ruvi', 'regressions', 'BUG-9.json'), 'utf8'));
  assert.equal(record9.reproduction.status, 'not-reproduced');
  assert.equal(record9.verified, false);

  const state2 = { fixed: false };
  const second = await startServer(appHandler(state2));
  t.after(() => second.server.close());

  // Promotion during verify must not overwrite a manual file at the same path.
  writeExplore('exp-fix', second.base, 'BUG-7');
  const manual7 = path.join(cwd, 'tests', 'regression-bug-7-status-endpoint-reports-failure.yaml');
  const manualText = 'name: Manually edited test\nplatform: web\ntarget:\n  url: ' + second.base + '/page.html\nsteps:\n  - wait: 1\n';
  fs.writeFileSync(manual7, manualText);
  const repro7 = await runCli(cwd, ['reproduce', 'BUG-7', '--explore', 'exp-fix', '--json']);
  assert.equal(repro7.status, 0, repro7.stderr + repro7.stdout);
  const repro7Result = JSON.parse(repro7.stdout);
  assert.equal(repro7Result.reproduced, true);
  state2.fixed = true;
  const verified7 = await runCli(cwd, ['verify', '--last-failure', '--json']);
  assert.equal(verified7.status, 0, verified7.stderr + verified7.stdout);
  const verified7Result = JSON.parse(verified7.stdout);
  assert.equal(verified7Result.passed, true);
  assert.equal(verified7Result.bugId, 'BUG-7');
  assert.notEqual(verified7Result.regression, 'tests/regression-bug-7-status-endpoint-reports-failure.yaml');
  assert.ok(fs.existsSync(path.join(cwd, verified7Result.regression)));
  assert.equal(fs.readFileSync(manual7, 'utf8'), manualText);
  const record7 = JSON.parse(fs.readFileSync(path.join(cwd, '.ruvi', 'regressions', 'BUG-7.json'), 'utf8'));
  assert.equal(record7.testFile, verified7Result.regression);
  assert.equal(record7.verified, true);

  // A normal regression create also avoids overwriting a manual file.
  state2.fixed = false;
  writeExplore('exp-create', second.base, 'BUG-8');
  const manual8 = path.join(cwd, 'tests', 'regression-bug-8-status-endpoint-reports-failure.yaml');
  fs.writeFileSync(manual8, 'name: Keep this manual test\nplatform: web\nsteps:\n  - wait: 1\n');
  const created8 = await runCli(cwd, ['regression', 'create', 'BUG-8', '--explore', 'exp-create', '--json']);
  assert.equal(created8.status, 0, created8.stderr + created8.stdout);
  const created8Result = JSON.parse(created8.stdout);
  assert.equal(created8Result.created, true);
  assert.equal(created8Result.reproduced, true);
  assert.notEqual(created8Result.file, 'tests/regression-bug-8-status-endpoint-reports-failure.yaml');
  assert.equal(fs.readFileSync(manual8, 'utf8'), 'name: Keep this manual test\nplatform: web\nsteps:\n  - wait: 1\n');
});

test('Playwright export runs browser-specific and visual tests and refuses to overwrite manual files', async () => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true });
  fs.writeFileSync(
    path.join(cwd, 'tests', 'export.yaml'),
    `name: Browser and visual export\nplatform: web\nbrowser: chromium\ntarget:\n  url: "${demoUrl}"\nsteps:\n  - click: "#add-headphones"\n  - expectText: "$59.00"\n  - visual: checkout screen\n`,
  );
  // Create the RUVI visual baseline first; export must copy it for Playwright.
  const baselineRun = await runCli(cwd, ['run', 'tests/export.yaml', '--json']);
  assert.equal(baselineRun.status, 0, baselineRun.stderr + baselineRun.stdout);
  const exported = await runCli(cwd, ['export-playwright', 'tests/export.yaml', '--out', 'out', '--json']);
  assert.equal(exported.status, 0, exported.stderr + exported.stdout);
  const outFile = path.join(cwd, 'out', 'export.spec.ts');
  const code = fs.readFileSync(outFile, 'utf8');
  assert.match(code, /^test\.use\(\{ browserName: "chromium"/m);
  assert.match(code, /viewport: \{\{"width":1280,"height":800\}\}|viewport: \{"width":1280,"height":800\}/);
  assert.ok(code.indexOf('test.use(') < code.indexOf('test.describe('), 'browserName must be set at file level');
  assert.match(code, /toHaveScreenshot\("checkout-screen\.png"/);
  assert.match(code, /threshold: 0\.12/);

  fs.symlinkSync(path.join(repo, 'node_modules'), path.join(cwd, 'node_modules'), 'dir');
  const envNoCi = { ...cleanEnv };
  delete envNoCi.CI;
  const pwCli = path.join(repo, 'node_modules', '@playwright', 'test', 'cli.js');
  const runPw = () =>
    spawnSync(process.execPath, [pwCli, 'test', 'out/export.spec.ts', '--reporter=line', '--workers=1'], {
      cwd,
      env: envNoCi,
      encoding: 'utf8',
      timeout: 60000,
    });
  const pw1 = runPw();
  assert.equal(pw1.status, 0, pw1.stdout + pw1.stderr);
  const pw2 = runPw();
  assert.equal(pw2.status, 0, pw2.stdout + pw2.stderr);

  const manual = code + '// manual edit that must survive\n';
  fs.writeFileSync(outFile, manual);
  const again = await runCli(cwd, ['export-playwright', 'tests/export.yaml', '--out', 'out', '--json']);
  assert.notEqual(again.status, 0);
  assert.match(again.stderr + again.stdout, /Refusing to overwrite/);
  assert.equal(fs.readFileSync(outFile, 'utf8'), manual);
});

test('accessibility audit catches empty labels, broken aria-labelledby, button inputs and unknown rules', async (t) => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true });
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      '<!doctype html><html lang=" "><head><title> </title></head><body>' +
        '<img src="x.png" /><input id="a" aria-labelledby="missing" />' +
        '<label for="b"></label><input id="b" /><input type="button" /><input type="image" src="x.png" />' +
        '</body></html>',
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => server.close());
  fs.writeFileSync(
    path.join(cwd, 'tests', 'a11y.yaml'),
    `name: A11y edge cases\nplatform: web\ntarget:\n  url: ${base}/\nsteps:\n  - a11y: {}\n`,
  );
  const res = await runCli(cwd, ['run', 'tests/a11y.yaml', '--json']);
  assert.equal(res.status, 1, res.stderr + res.stdout);
  const parsedRun = JSON.parse(res.stdout);
  const results = Array.isArray(parsedRun) ? parsedRun : [parsedRun];
  assert.equal(results.length, 1);
  const error = results[0].steps[0].error;
  for (const rule of ['html-lang', 'document-title', 'image-alt', 'input-label', 'button-name']) {
    assert.match(error, new RegExp(rule), `missing a11y rule ${rule}`);
  }
  const { parseSpec } = await load('core/spec.js');
  assert.throws(
    () => parseSpec('name: Bad rule\nplatform: web\nsteps:\n  - a11y: { rules: [imag-alt] }\n', 'bad.yaml'),
    /Unknown accessibility rule/,
  );
});

test('failure clustering keeps repeated unresolved failures and drops failures fixed by a later pass', async () => {
  const cwd = tmp();
  const writeRun = (id, endedAt, status, file, extra = {}) => {
    const dir = path.join(cwd, 'runs', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'result.json'),
      JSON.stringify({
        id,
        name: `Test ${file}`,
        platform: 'web',
        file,
        status,
        dryRun: false,
        startedAt: endedAt,
        endedAt,
        durationMs: 1,
        artifactsDir: '',
        steps:
          status === 'failed'
            ? [
                {
                  index: 1,
                  step: { kind: 'expectText', text: 'OK' },
                  title: 'expect text "OK"',
                  status: 'failed',
                  ms: 1,
                  error: 'Timeout waiting for OK',
                },
              ]
            : [],
        ...extra,
      }),
    );
  };
  writeRun('r0', '2026-01-01T00:00:00.000Z', 'failed', 'tests/a.yaml');
  writeRun('r1', '2026-01-01T00:01:00.000Z', 'failed', 'tests/a.yaml');
  let res = await runCli(cwd, ['cluster', '--json']);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  let clusters = JSON.parse(res.stdout);
  assert.equal(clusters.length, 1);
  assert.equal(clusters[0].count, 2, 'both unresolved runs from the same test must be clustered');

  writeRun('r2', '2026-01-01T00:02:00.000Z', 'passed', 'tests/a.yaml');
  res = await runCli(cwd, ['cluster', '--json']);
  assert.deepEqual(JSON.parse(res.stdout), []);

  writeRun('r3', '2026-01-01T00:03:00.000Z', 'failed', 'tests/a.yaml', { caseLabel: 'case-a' });
  writeRun('r4', '2026-01-01T00:04:00.000Z', 'failed', 'tests/a.yaml', { caseLabel: 'case-b' });
  res = await runCli(cwd, ['cluster', '--json']);
  clusters = JSON.parse(res.stdout);
  assert.equal(clusters.length, 1);
  assert.equal(clusters[0].count, 2);
});

test('watch mode catches edits made while a test run is in progress', async () => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true });
  const testFile = path.join(cwd, 'tests', 'slow.yaml');
  const yaml = `name: Slow watch test\nplatform: web\ntimeoutMs: 8000\ntarget:\n  url: "${demoUrl}"\nsteps:\n  - wait: 1200\n`;
  fs.writeFileSync(testFile, yaml);
  const child = spawn(process.execPath, [cli, 'watch', 'tests'], { cwd, env: cleanEnv });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  const closed = new Promise((resolve) => child.on('close', (code) => resolve(code)));
  const waitFor = async (pattern, timeoutMs = 20000) => {
    const start = Date.now();
    while (!pattern.test(out) && Date.now() - start < timeoutMs) {
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  let code = 'not-run';
  try {
    await waitFor(/Slow watch test/);
    // Change the test while the initial browser run is still executing.
    fs.writeFileSync(testFile, yaml.replace('wait: 1200', 'wait: 1300'));
    await waitFor(/Changed:/);
    assert.match(out, /Changed:/);
    await waitFor(/Rerunning 1 affected test/);
    assert.match(out, /Rerunning 1 affected test/);
    await waitFor(/\[PASS\]/, 20000);
    child.kill('SIGINT');
    code = await Promise.race([closed, new Promise((resolve) => setTimeout(() => resolve('timeout'), 5000))]);
    assert.notEqual(code, 'timeout', `watch did not stop on SIGINT; stderr: ${err}`);
    assert.equal(code, 0, err);
  } finally {
    if (code === 'not-run' || code === 'timeout') child.kill('SIGKILL');
  }
});

test('watch mode runs tests at start, reruns affected tests on change, and stops on SIGINT', async () => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'tests', 'watch.yaml'), 'name: Watch test\nplatform: web\nsteps:\n  - wait: 1\n');
  const child = spawn(process.execPath, [cli, 'watch', 'tests', '--dry-run'], { cwd, env: cleanEnv });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  const closed = new Promise((resolve) => child.on('close', (code) => resolve(code)));
  const waitFor = async (pattern, timeoutMs = 15000) => {
    const start = Date.now();
    while (!pattern.test(out) && Date.now() - start < timeoutMs) {
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  let code = 'not-run';
  try {
    await waitFor(/Watching for changes/);
    await waitFor(/\[PASS\]/);
    assert.match(out, /Watching for changes/);
    assert.match(out, /\[PASS\]/);

    // Touch a test file to trigger a rerun of the affected test.
    out = '';
    await new Promise((r) => setTimeout(r, 1000));
    fs.writeFileSync(path.join(cwd, 'tests', 'watch.yaml'), 'name: Watch test\nplatform: web\nsteps:\n  - wait: 2\n');
    await waitFor(/\[PASS\]/, 20000);
    assert.match(out, /Changed:/);
    assert.match(out, /Rerunning 1 affected test/);
    assert.match(out, /\[PASS\]/);
    child.kill('SIGINT');
    code = await Promise.race([closed, new Promise((resolve) => setTimeout(() => resolve('timeout'), 5000))]);
    assert.notEqual(code, 'timeout', `watch did not stop on SIGINT; stderr: ${err}`);
    assert.equal(code, 0, err);
  } finally {
    if (code === 'not-run' || code === 'timeout') child.kill('SIGKILL');
  }
});

test('watch helpers and viewport/browser parsers validate their input', async () => {
  const { listWatchFiles, diffSnapshots } = await load('core/watch.js');
  const { parseBrowserList, parseViewport, parseViewportList } = await load('core/viewports.js');
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
  fs.mkdirSync(path.join(cwd, 'runs'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'src', 'a.js'), '1');
  fs.writeFileSync(path.join(cwd, 'runs', 'skip.txt'), 'ignored');
  const first = listWatchFiles(cwd);
  assert.deepEqual(Object.keys(first), ['src/a.js']);
  fs.writeFileSync(path.join(cwd, 'src', 'b.js'), '2');
  const second = listWatchFiles(cwd);
  assert.deepEqual(diffSnapshots(first, second), ['src/b.js']);
  fs.rmSync(path.join(cwd, 'src', 'a.js'));
  const third = listWatchFiles(cwd);
  assert.deepEqual(diffSnapshots(second, third), ['src/a.js']);

  assert.deepEqual(parseBrowserList('chromium,firefox,chromium'), ['chromium', 'firefox']);
  assert.throws(() => parseBrowserList('netscape'), /Invalid browser/);
  assert.deepEqual(parseViewport('phone'), { name: 'phone', width: 375, height: 812 });
  assert.deepEqual(parseViewport('1440x900'), { width: 1440, height: 900 });
  assert.throws(() => parseViewport('tiny'), /Invalid viewport/);
  assert.equal(parseViewportList('desktop,phone,desktop').length, 2);
});

test('release review 9: dry-run reproduce, data-case diff verify, required baselines and unconfirmed bugs are safe', async (t) => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true });
  let hits = 0;
  let fixed = false;
  const server = http.createServer((req, res) => {
    if ((req.url ?? '').startsWith('/api/status')) {
      hits++;
      res.writeHead(fixed ? 200 : 500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: fixed }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html lang="en"><head><title>Review</title></head><body>OK</body></html>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => server.close());

  const caseSteps = [
    {
      title: 'GET /api/status (status 200, JSON match)',
      step: { kind: 'request', method: 'GET', url: '/api/status', expectStatus: 200, expectJson: { ok: true } },
      status: 'failed',
      ms: 5,
      error: 'Unexpected response status for GET /api/status: expected 200, got 500 — {"ok":false}',
    },
  ];
  const exploreDir = path.join(cwd, 'explores', 'exp-dry');
  fs.mkdirSync(exploreDir, { recursive: true });
  fs.writeFileSync(
    path.join(exploreDir, 'result.json'),
    JSON.stringify({
      id: 'exp-dry',
      brief: 'Check the status endpoint',
      platform: 'web',
      target: { url: `${base}/page.html` },
      status: 'failed',
      dryRun: false,
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      durationMs: 10,
      cases: [{ title: 'Check API status', goal: 'Verify status', steps: caseSteps, status: 'failed', bugId: 'BUG-1' }],
      bugs: [
        {
          id: 'BUG-1',
          title: 'Status endpoint reports failure',
          severity: 'high',
          caseTitle: 'Check API status',
          expected: 'GET /api/status returns 200 with {"ok":true}',
          actual: 'GET /api/status returns 500 with {"ok":false}',
          reproSteps: [caseSteps[0].title],
          evidence: [],
          confidence: 'confirmed',
        },
      ],
      reportHtml: '',
      reportMd: '',
    }),
  );

  // reproduce --dry-run must not call the app or save a repro link.
  const dry = await runCli(cwd, ['reproduce', 'BUG-1', '--explore', 'exp-dry', '--dry-run', '--json']);
  assert.equal(dry.status, 1, dry.stderr + dry.stdout);
  const dryResult = JSON.parse(dry.stdout);
  assert.equal(dryResult.run.dryRun, true);
  assert.equal(dryResult.reproduced, false);
  assert.match(dryResult.reproductionReason, /dry run/);
  assert.equal(hits, 0);
  assert.equal(fs.existsSync(path.join(cwd, '.ruvi', 'repro', 'BUG-1.json')), false);

  // Git diff verification must run every data-driven case.
  const git = (args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(git(['init', '-q']).status, 0);
  assert.equal(git(['config', 'user.email', 'test@example.com']).status, 0);
  assert.equal(git(['config', 'user.name', 'Test']).status, 0);
  const casesFile = path.join(cwd, 'tests', 'cases.yaml');
  fs.writeFileSync(
    casesFile,
    `name: Cases\nplatform: web\ntimeoutMs: 500\ntarget:\n  url: ${base}/page.html\ncases:\n  - caseName: ok\n    expected: OK\nsteps:\n  - expectText: "{{expected}}"\n`,
  );
  assert.equal(git(['add', 'tests/cases.yaml']).status, 0);
  assert.equal(git(['commit', '-q', '-m', 'one case']).status, 0);
  const c1 = git(['rev-parse', 'HEAD']).stdout.trim();
  fs.writeFileSync(
    casesFile,
    `name: Cases\nplatform: web\ntimeoutMs: 500\ntarget:\n  url: ${base}/page.html\ncases:\n  - caseName: ok\n    expected: OK\n  - caseName: bad\n    expected: NOPE\nsteps:\n  - expectText: "{{expected}}"\n`,
  );
  assert.equal(git(['add', 'tests/cases.yaml']).status, 0);
  assert.equal(git(['commit', '-q', '-m', 'two cases']).status, 0);
  const diffVerify = await runCli(cwd, ['verify', '--before', c1, '--after', 'HEAD', '--json']);
  assert.equal(diffVerify.status, 1, diffVerify.stderr + diffVerify.stdout);
  const diffResult = JSON.parse(diffVerify.stdout);
  assert.equal(diffResult.passed, false);
  assert.equal(diffResult.runs.length, 2);
  assert.match(diffResult.summary, /VERIFY FAILED/);

  // verify --last-failure must not create a missing visual baseline and claim a fix.
  fs.writeFileSync(
    path.join(cwd, 'tests', 'visual.yaml'),
    `name: Missing baseline\nplatform: web\ntarget:\n  url: "${demoUrl}"\nsteps:\n  - visual: missing screen\n`,
  );
  const missing = await runCli(cwd, ['run', 'tests/visual.yaml', '--require-baselines', '--json']);
  assert.equal(missing.status, 1, missing.stderr + missing.stdout);
  const visualVerify = await runCli(cwd, ['verify', '--last-failure', '--json']);
  assert.equal(visualVerify.status, 1, visualVerify.stderr + visualVerify.stdout);
  const visualResult = JSON.parse(visualVerify.stdout);
  assert.equal(visualResult.passed, false);
  assert.doesNotMatch(visualResult.summary, /FIX VERIFIED/);
  assert.equal(fs.existsSync(path.join(cwd, 'visual-baselines')), false);

  // A bug first reported as not reproduced cannot later be promoted to a verified regression.
  fixed = true;
  const notReproduced = await runCli(cwd, ['reproduce', 'BUG-1', '--explore', 'exp-dry', '--json']);
  assert.equal(notReproduced.status, 1, notReproduced.stderr + notReproduced.stdout);
  assert.equal(JSON.parse(notReproduced.stdout).reproduced, false);
  assert.ok(hits > 0);
  const reproLink = JSON.parse(fs.readFileSync(path.join(cwd, '.ruvi', 'repro', 'BUG-1.json'), 'utf8'));
  assert.equal(reproLink.reproduced, false);
  fixed = false;
  const reproFail = await runCli(cwd, ['run', '.ruvi/repro/BUG-1.yaml', '--json']);
  assert.equal(reproFail.status, 1, reproFail.stderr + reproFail.stdout);
  fixed = true;
  const unconfirmedVerify = await runCli(cwd, ['verify', '--last-failure', '--json']);
  assert.equal(unconfirmedVerify.status, 1, unconfirmedVerify.stderr + unconfirmedVerify.stdout);
  const unconfirmedResult = JSON.parse(unconfirmedVerify.stdout);
  assert.equal(unconfirmedResult.passed, false);
  assert.match(unconfirmedResult.summary, /NOT VERIFIED/);
  assert.equal(unconfirmedResult.regression, undefined);
  assert.equal(fs.existsSync(path.join(cwd, '.ruvi', 'regressions', 'BUG-1.json')), false);

  // A regression record created with not-reproduced status stays unverified.
  const createNotReproduced = await runCli(cwd, ['regression', 'create', 'BUG-1', '--explore', 'exp-dry', '--json']);
  assert.equal(createNotReproduced.status, 1, createNotReproduced.stderr + createNotReproduced.stdout);
  const createResult = JSON.parse(createNotReproduced.stdout);
  assert.equal(createResult.reproduced, false);
  fixed = false;
  const linkedFail = await runCli(cwd, ['run', createResult.file, '--json']);
  assert.equal(linkedFail.status, 1, linkedFail.stderr + linkedFail.stdout);
  fixed = true;
  const linkedVerify = await runCli(cwd, ['verify', '--last-failure', '--json']);
  assert.equal(linkedVerify.status, 1, linkedVerify.stderr + linkedVerify.stdout);
  const linkedResult = JSON.parse(linkedVerify.stdout);
  assert.equal(linkedResult.passed, false);
  assert.match(linkedResult.summary, /reproduced/);
  const linkedRecord = JSON.parse(fs.readFileSync(path.join(cwd, '.ruvi', 'regressions', 'BUG-1.json'), 'utf8'));
  assert.notEqual(linkedRecord.verified, true);
});

test('release review 9: two explores sharing a bug id stay separate, a11y filters and watch content hashes do not drop failures', async () => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (url.pathname === '/a') {
      res.end('<!doctype html><html lang="en"><head><title>A</title></head><body>A_BROKEN</body></html>');
      return;
    }
    if (url.pathname === '/b') {
      res.end('<!doctype html><html lang="en"><head><title>B</title></head><body>B_BROKEN</body></html>');
      return;
    }
    if (url.pathname === '/many.html') {
      res.end('<!doctype html><html lang="en"><head><title>Many</title></head><body>' + '<img src="x.png">'.repeat(210) + '<button></button></body></html>');
      return;
    }
    res.end(
      '<!doctype html><html lang="en"><head><title>Edges</title></head><body>' +
        '<input type="submit" value=""><div role="img"></div></body></html>',
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const writeExplore = (id, pathName, expected) => {
      const dir = path.join(cwd, 'explores', id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'result.json'),
        JSON.stringify({
          id,
          brief: 'Check shared bug',
          platform: 'web',
          target: { url: `${base}/${pathName}` },
          status: 'failed',
          dryRun: false,
          startedAt: new Date().toISOString(),
          endedAt: new Date().toISOString(),
          durationMs: 10,
          cases: [
            {
              title: 'Check page text',
              goal: 'Check text',
              steps: [
                {
                  title: `expect text "${expected}"`,
                  step: { kind: 'expectText', text: expected },
                  status: 'failed',
                  ms: 5,
                  error: `Expected text "${expected}" was not found.`,
                },
              ],
              status: 'failed',
              bugId: 'BUG-1',
            },
          ],
          bugs: [
            {
              id: 'BUG-1',
              title: 'Shared bug title',
              severity: 'high',
              caseTitle: 'Check page text',
              expected,
              actual: 'wrong text',
              reproSteps: [`expect text "${expected}"`],
              evidence: [],
              confidence: 'confirmed',
            },
          ],
          reportHtml: '',
          reportMd: '',
        }),
      );
    };
    writeExplore('exp-a', 'a', 'A_OK');
    writeExplore('exp-b', 'b', 'B_OK');
    const reproA = await runCli(cwd, ['reproduce', 'BUG-1', '--explore', 'exp-a', '--json']);
    assert.equal(reproA.status, 0, reproA.stderr + reproA.stdout);
    const fileA = JSON.parse(reproA.stdout).file;
    const textA = fs.readFileSync(path.join(cwd, fileA), 'utf8');
    const reproB = await runCli(cwd, ['reproduce', 'BUG-1', '--explore', 'exp-b', '--json']);
    assert.equal(reproB.status, 0, reproB.stderr + reproB.stdout);
    const fileB = JSON.parse(reproB.stdout).file;
    assert.notEqual(fileB, fileA);
    assert.equal(fs.readFileSync(path.join(cwd, fileA), 'utf8'), textA);
    assert.match(fs.readFileSync(path.join(cwd, fileB), 'utf8'), /B_OK/);

    const createA = await runCli(cwd, ['regression', 'create', 'BUG-1', '--explore', 'exp-a', '--json']);
    assert.equal(createA.status, 0, createA.stderr + createA.stdout);
    const createdA = JSON.parse(createA.stdout);
    const yamlA = fs.readFileSync(path.join(cwd, createdA.file), 'utf8');
    const createB = await runCli(cwd, ['regression', 'create', 'BUG-1', '--explore', 'exp-b', '--json']);
    assert.equal(createB.status, 0, createB.stderr + createB.stdout);
    const createdB = JSON.parse(createB.stdout);
    assert.notEqual(createdB.file, createdA.file);
    assert.equal(fs.readFileSync(path.join(cwd, createdA.file), 'utf8'), yamlA);
    assert.match(fs.readFileSync(path.join(cwd, createdB.file), 'utf8'), /B_OK/);
    const recordA = JSON.parse(fs.readFileSync(path.join(cwd, '.ruvi', 'regressions', 'BUG-1.json'), 'utf8'));
    const recordB = JSON.parse(fs.readFileSync(path.join(cwd, '.ruvi', 'regressions', 'BUG-1--exp-b.json'), 'utf8'));
    assert.equal(recordA.exploreId, 'exp-a');
    assert.equal(recordB.exploreId, 'exp-b');

    // A rule filter must not lose issues after 200 unrelated findings.
    fs.writeFileSync(
      path.join(cwd, 'tests', 'many.yaml'),
      `name: Many issues\nplatform: web\ntarget:\n  url: ${base}/many.html\nsteps:\n  - a11y: { rules: [button-name] }\n`,
    );
    const many = await runCli(cwd, ['run', 'tests/many.yaml', '--json']);
    assert.equal(many.status, 1, many.stderr + many.stdout);
    const manyResult = JSON.parse(many.stdout);
    assert.match(manyResult.steps[0].error, /button-name/);

    // Empty submit values and role=img need names.
    fs.writeFileSync(
      path.join(cwd, 'tests', 'edges.yaml'),
      `name: A11y edges\nplatform: web\ntarget:\n  url: ${base}/edges.html\nsteps:\n  - a11y: {}\n`,
    );
    const edges = await runCli(cwd, ['run', 'tests/edges.yaml', '--json']);
    assert.equal(edges.status, 1, edges.stderr + edges.stdout);
    const edgeError = JSON.parse(edges.stdout).steps[0].error;
    assert.match(edgeError, /button-name/);
    assert.match(edgeError, /image-alt/);

    // Watch detects edits even when mtime and size stay the same.
    const watchDir = tmp();
    fs.mkdirSync(path.join(watchDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(watchDir, '.ruvi'), { recursive: true });
    const appFile = path.join(watchDir, 'src', 'app.js');
    fs.writeFileSync(appFile, 'abc');
    fs.writeFileSync(path.join(watchDir, '.ruvi', 'config.yaml'), 'profiles: {}\n');
    const { listWatchFiles, diffSnapshots } = await load('core/watch.js');
    const first = listWatchFiles(watchDir);
    assert.ok(first['src/app.js']);
    assert.ok(first['.ruvi/config.yaml']);
    const old = fs.statSync(appFile);
    fs.writeFileSync(appFile, 'xyz');
    fs.utimesSync(appFile, old.atime, old.mtime);
    const second = listWatchFiles(watchDir);
    assert.deepEqual(diffSnapshots(first, second), ['src/app.js']);
    fs.writeFileSync(path.join(watchDir, '.ruvi', 'config.yaml'), 'profiles: { x: {} }\n');
    const third = listWatchFiles(watchDir);
    assert.deepEqual(diffSnapshots(second, third), ['.ruvi/config.yaml']);
  } finally {
    server.close();
  }
});

test('release review 10: edited regression assertions, force dry runs, moved tests, data cases in dashboard/MCP and Electron export are safe', async (t) => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true });
  const state = { fixed: false };
  const app = await startServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/cases') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('OK');
      return;
    }
    if (url.pathname === '/state') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ state: state.fixed ? 'FIXED' : 'BROKEN' }));
      return;
    }
    if (url.pathname === '/app') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html lang="en"><head><title>App</title></head><body>App</body></html>');
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });
  t.after(() => app.server.close());

  const caseStep = { kind: 'request', method: 'GET', url: '/state', expectStatus: 200, expectJson: { state: 'FIXED' } };
  const caseSteps = [
    { title: 'GET /state (status 200, JSON match)', step: caseStep, status: 'failed', ms: 5, error: 'JSON response did not match state FIXED' },
  ];
  const writeExplore = (id, bugId) => {
    const dir = path.join(cwd, 'explores', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'result.json'),
      JSON.stringify({
        id,
        brief: 'Check the fixed text',
        platform: 'web',
        target: { url: `${app.base}/app` },
        status: 'failed',
        dryRun: false,
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        durationMs: 10,
        cases: [{ title: 'Check fixed text', goal: 'Verify fixed text', steps: caseSteps, status: 'failed', bugId }],
        bugs: [
          {
            id: bugId,
            title: 'Page shows fixed text',
            severity: 'high',
            caseTitle: 'Check fixed text',
            expected: 'FIXED',
            actual: 'BROKEN',
            reproSteps: ['GET /state (status 200, JSON match)'],
            evidence: [],
            confidence: 'confirmed',
          },
        ],
        reportHtml: '',
        reportMd: '',
      }),
    );
  };

  // 1. An edited regression or reproduction assertion cannot verify the original bug.
  writeExplore('exp-assert', 'BUG-1');
  const repro = await runCli(cwd, ['reproduce', 'BUG-1', '--explore', 'exp-assert', '--json']);
  assert.equal(repro.status, 0, repro.stderr + repro.stdout);
  assert.equal(JSON.parse(repro.stdout).reproduced, true);
  const reproFile = path.join(cwd, '.ruvi', 'repro', 'BUG-1.yaml');
  const reproOriginal = fs.readFileSync(reproFile, 'utf8');
  const lfPath = path.join(cwd, '.ruvi', 'last-failure.json');
  const reproLastFailure = fs.readFileSync(lfPath, 'utf8');

  fs.writeFileSync(reproFile, reproOriginal.replaceAll('FIXED', 'BROKEN'));
  const editedReproRun = await runCli(cwd, ['run', '.ruvi/repro/BUG-1.yaml', '--json']);
  assert.equal(editedReproRun.status, 0, editedReproRun.stderr + editedReproRun.stdout);
  const editedReproParsed = JSON.parse(editedReproRun.stdout);
  const editedReproResult = Array.isArray(editedReproParsed) ? editedReproParsed[0] : editedReproParsed;
  // Even if the last-failure hash matches the edited test, the original case hash blocks a pass.
  fs.writeFileSync(lfPath, JSON.stringify({ ...JSON.parse(reproLastFailure), specHash: editedReproResult.specHash }, null, 2));
  const editedVerify = await runCli(cwd, ['verify', '--last-failure', '--json']);
  assert.equal(editedVerify.status, 1, editedVerify.stderr + editedVerify.stdout);
  let v = JSON.parse(editedVerify.stdout);
  assert.equal(v.passed, false);
  assert.match(v.summary, /NOT VERIFIED/);
  assert.match(v.summary, /original bug case/);
  assert.doesNotMatch(v.summary, /FIX VERIFIED/);
  fs.writeFileSync(reproFile, reproOriginal);
  fs.writeFileSync(lfPath, reproLastFailure);

  const created = await runCli(cwd, ['regression', 'create', 'BUG-1', '--explore', 'exp-assert', '--json']);
  assert.equal(created.status, 0, created.stderr + created.stdout);
  const createdResult = JSON.parse(created.stdout);
  assert.equal(createdResult.reproduced, true);
  const regressionFile = path.join(cwd, createdResult.file);
  const regressionOriginal = fs.readFileSync(regressionFile, 'utf8');
  const regressionLastFailure = fs.readFileSync(lfPath, 'utf8');
  fs.writeFileSync(regressionFile, regressionOriginal.replaceAll('FIXED', 'BROKEN'));
  const editedRegressionRun = await runCli(cwd, ['run', createdResult.file, '--json']);
  assert.equal(editedRegressionRun.status, 0, editedRegressionRun.stderr + editedRegressionRun.stdout);
  const editedRegressionParsed = JSON.parse(editedRegressionRun.stdout);
  const editedRegressionResult = Array.isArray(editedRegressionParsed) ? editedRegressionParsed[0] : editedRegressionParsed;
  fs.writeFileSync(lfPath, JSON.stringify({ ...JSON.parse(regressionLastFailure), specHash: editedRegressionResult.specHash }, null, 2));
  const editedRegressionVerify = await runCli(cwd, ['verify', '--last-failure', '--json']);
  assert.equal(editedRegressionVerify.status, 1, editedRegressionVerify.stderr + editedRegressionVerify.stdout);
  v = JSON.parse(editedRegressionVerify.stdout);
  assert.equal(v.passed, false);
  assert.match(v.summary, /NOT VERIFIED/);
  assert.match(v.summary, /original bug case/);
  assert.doesNotMatch(v.summary, /FIX VERIFIED/);
  const recordAfterEdit = JSON.parse(fs.readFileSync(path.join(cwd, '.ruvi', 'regressions', 'BUG-1.json'), 'utf8'));
  assert.notEqual(recordAfterEdit.verified, true);

  fs.writeFileSync(regressionFile, regressionOriginal);
  fs.writeFileSync(lfPath, regressionLastFailure);
  state.fixed = true;
  const realFix = await runCli(cwd, ['verify', '--last-failure', '--json']);
  assert.equal(realFix.status, 0, realFix.stderr + realFix.stdout);
  v = JSON.parse(realFix.stdout);
  assert.equal(v.passed, true);
  assert.match(v.summary, /FIX VERIFIED/);

  // 2. regression create --force --dry-run never overwrites a manually edited test or record.
  const manualRegression = 'name: Hand edited regression\nplatform: web\ntarget:\n  url: ' + app.base + '/app\nsteps:\n  - wait: 1\n';
  fs.writeFileSync(regressionFile, manualRegression);
  const recordPath = path.join(cwd, '.ruvi', 'regressions', 'BUG-1.json');
  const recordBefore = fs.readFileSync(recordPath, 'utf8');
  const dryForce = await runCli(cwd, ['regression', 'create', 'BUG-1', '--explore', 'exp-assert', '--force', '--dry-run', '--json']);
  assert.equal(fs.existsSync(regressionFile), true);
  assert.equal(fs.readFileSync(regressionFile, 'utf8'), manualRegression);
  assert.equal(fs.readFileSync(recordPath, 'utf8'), recordBefore);
  assert.equal(JSON.parse(dryForce.stdout).reproduced, false);
  fs.writeFileSync(regressionFile, regressionOriginal);
  fs.writeFileSync(recordPath, recordBefore);

  // 3. Moving a regression test away cannot make another Explore's test at the same path get overwritten.
  state.fixed = false;
  writeExplore('exp-move-a', 'BUG-5');
  writeExplore('exp-move-b', 'BUG-5');
  const moveA = await runCli(cwd, ['regression', 'create', 'BUG-5', '--explore', 'exp-move-a', '--json']);
  assert.equal(moveA.status, 0, moveA.stderr + moveA.stdout);
  const moveAResult = JSON.parse(moveA.stdout);
  fs.renameSync(path.join(cwd, moveAResult.file), path.join(cwd, 'tests', 'moved-a.yaml'));
  const moveB = await runCli(cwd, ['regression', 'create', 'BUG-5', '--explore', 'exp-move-b', '--json']);
  assert.equal(moveB.status, 0, moveB.stderr + moveB.stdout);
  const moveBResult = JSON.parse(moveB.stdout);
  assert.notEqual(moveBResult.file, moveAResult.file);
  const bContent = fs.readFileSync(path.join(cwd, moveBResult.file), 'utf8');
  const forceA = await runCli(cwd, ['regression', 'create', 'BUG-5', '--explore', 'exp-move-a', '--force', '--json']);
  assert.equal(forceA.status, 0, forceA.stderr + forceA.stdout);
  const forceAResult = JSON.parse(forceA.stdout);
  assert.notEqual(forceAResult.file, moveBResult.file);
  assert.equal(fs.readFileSync(path.join(cwd, moveBResult.file), 'utf8'), bContent);
  assert.equal(fs.existsSync(path.join(cwd, 'tests', 'moved-a.yaml')), true);

  // A file moved from another Explore session into this record's path is also preserved.
  writeExplore('exp-move-c', 'BUG-6');
  writeExplore('exp-move-d', 'BUG-6');
  const moveC = await runCli(cwd, ['regression', 'create', 'BUG-6', '--explore', 'exp-move-c', '--json']);
  const moveD = await runCli(cwd, ['regression', 'create', 'BUG-6', '--explore', 'exp-move-d', '--json']);
  assert.equal(moveC.status, 0, moveC.stderr + moveC.stdout);
  assert.equal(moveD.status, 0, moveD.stderr + moveD.stdout);
  const moveCResult = JSON.parse(moveC.stdout);
  const moveDResult = JSON.parse(moveD.stdout);
  const cPath = path.join(cwd, moveCResult.file);
  const dPath = path.join(cwd, moveDResult.file);
  for (let i = 0; i < 2; i++) {
    const repeated = await runCli(cwd, ['regression', 'create', 'BUG-6', '--explore', 'exp-move-c', '--force', '--no-run', '--json']);
    assert.equal(JSON.parse(repeated.stdout).file, moveCResult.file);
  }
  const dContent = fs.readFileSync(dPath, 'utf8').replaceAll('\n', '\r\n');
  fs.writeFileSync(dPath, dContent);
  fs.renameSync(cPath, path.join(cwd, 'tests', 'moved-c.yaml'));
  fs.renameSync(dPath, cPath);
  const forceC = await runCli(cwd, ['regression', 'create', 'BUG-6', '--explore', 'exp-move-c', '--force', '--json']);
  assert.equal(forceC.status, 0, forceC.stderr + forceC.stdout);
  const forceCResult = JSON.parse(forceC.stdout);
  assert.equal(fs.readFileSync(cPath, 'utf8'), dContent);
  assert.notEqual(forceCResult.file, moveCResult.file);
  assert.equal(fs.existsSync(path.join(cwd, forceCResult.file)), true);

  // 4. Dashboard and MCP run every data-driven case and report the failing case.
  const casesFile = path.join(cwd, 'tests', 'cases.yaml');
  fs.writeFileSync(
    casesFile,
    `name: Cases dashboard\nplatform: web\ntarget:\n  url: ${app.base}/cases\ncases:\n  - caseName: good\n    expected: OK\n  - caseName: bad\n    expected: MISSING\nsteps:\n  - request: { method: GET, url: "/cases", expectStatus: 200, expectBody: "{{expected}}" }\n`,
  );
  const cliCases = await runCli(cwd, ['run', 'tests/cases.yaml', '--json']);
  assert.equal(cliCases.status, 1, cliCases.stderr + cliCases.stdout);
  const cliCaseRuns = JSON.parse(cliCases.stdout);
  assert.equal(Array.isArray(cliCaseRuns) ? cliCaseRuns.length : 1, 2);
  const { startServer: startDashboard } = await load('server/server.js');
  const dashboard = await startDashboard({ port: 0, testsDir: path.join(cwd, 'tests'), cwd, token: 'review-token' });
  try {
    const port = dashboard.address().port;
    const apiRes = await fetch(`http://127.0.0.1:${port}/api/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-ruvi-token': 'review-token' },
      body: JSON.stringify({ file: 'tests/cases.yaml' }),
    });
    assert.equal(apiRes.status, 200);
    const apiData = await apiRes.json();
    assert.equal(apiData.status, 'failed');
    assert.equal(apiData.cases.length, 2);
    assert.ok(apiData.cases.some((c) => c.caseLabel === 'bad' && c.status === 'failed' && c.error));
    assert.equal(apiData.runs.length, 2);
    assert.equal(apiData.runs.filter((r) => r.status === 'failed').length, 1);
  } finally {
    await new Promise((resolve) => dashboard.close(resolve));
  }
  const mcpInput =
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ruvi_run_test', arguments: { file: 'tests/cases.yaml' } } }) + '\n';
  const mcpRun = await new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, 'mcp'], { cwd, env: cleanEnv });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.stdin.end(mcpInput);
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ status: null, stdout, stderr: `${stderr}\nTIMEOUT` });
    }, 30000);
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
  assert.equal(mcpRun.status, 0, mcpRun.stderr + mcpRun.stdout);
  const mcpReply = JSON.parse(mcpRun.stdout.trim().split('\n').pop());
  assert.equal(mcpReply.result.isError, undefined, mcpReply.result?.content?.[0]?.text);
  const mcpText = mcpReply.result.content[0].text;
  assert.match(mcpText, /^FAILED Cases dashboard — 1\/2 case\(s\) passed/);
  assert.match(mcpText, /bad/);

  // 5. Exported Electron tests launch Electron, so a missing executable fails in Playwright.
  const missingExe = path.join(cwd, 'missing-electron-app');
  fs.writeFileSync(
    path.join(cwd, 'tests', 'electron.yaml'),
    `name: Electron missing app\nplatform: electron\ntimeoutMs: 500\ntarget:\n  executable: ${JSON.stringify(missingExe)}\nsteps:\n  - wait: 1\n`,
  );
  const electronExport = await runCli(cwd, ['export-playwright', 'tests/electron.yaml', '--out', 'electron-out', '--json']);
  assert.equal(electronExport.status, 0, electronExport.stderr + electronExport.stdout);
  const electronOut = path.join(cwd, JSON.parse(electronExport.stdout)[0].output);
  const electronCode = fs.readFileSync(electronOut, 'utf8');
  assert.match(electronCode, /_electron as electron/);
  assert.match(electronCode, /electron\.launch\(/);
  assert.match(electronCode, /executablePath/);
  assert.match(electronCode, /async \(\) =>/);
  assert.doesNotMatch(electronCode, /async \(\{ page \}\) =>/);
  fs.symlinkSync(path.join(repo, 'node_modules'), path.join(cwd, 'node_modules'), 'dir');
  const envNoCi = { ...cleanEnv };
  delete envNoCi.CI;
  const pwCli = path.join(repo, 'node_modules', '@playwright', 'test', 'cli.js');
  const pwElectron = spawnSync(
    process.execPath,
    [pwCli, 'test', 'electron-out/electron.spec.ts', '--reporter=line', '--workers=1'],
    { cwd, env: envNoCi, encoding: 'utf8', timeout: 30000 },
  );
  assert.notEqual(pwElectron.status, 0, pwElectron.stdout + pwElectron.stderr);
  assert.match(pwElectron.stdout + pwElectron.stderr, /missing-electron-app|does not exist|ENOENT/i);
});
