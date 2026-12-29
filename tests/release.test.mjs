// RUVI 0.8.0 release regression suite.
// Run from the RUVI repository root after a build: npm test
// (or: node --test tests/release.test.mjs).
// Runs offline: no live provider, browser, credentials or devices are needed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

const checkout = process.cwd();
const dist = path.join(checkout, 'dist');
const cli = path.join(dist, 'cli.js');
assert.ok(fs.existsSync(cli), 'Run npm run build first, then start this test from the RUVI repository root.');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-review-'));
const originalEnv = { ...process.env };
const originalFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = originalFetch;
  process.chdir(checkout);
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, originalEnv);
  fs.rmSync(scratch, { recursive: true, force: true });
});
process.chdir(scratch);
const env = {
  PATH: originalEnv.PATH ?? '',
  HOME: scratch,
  USERPROFILE: scratch,
  TMPDIR: scratch, TMP: scratch, TEMP: scratch,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: path.join(scratch, 'no-gitconfig'),
};
for (const key of ['SystemRoot', 'WINDIR', 'PATHEXT', 'LANG']) {
  if (originalEnv[key]) env[key] = originalEnv[key];
}
for (const key of Object.keys(process.env)) delete process.env[key];
Object.assign(process.env, env);
globalThis.fetch = async () => { throw new Error('This test suite runs offline.'); };

const load = file => import(pathToFileURL(path.join(dist, file)).href);
const requireFromCheckout = createRequire(path.join(checkout, 'package.json'));
const { runSpec, executeStep } = await load('core/runner.js');
const { cacheDir, cacheFile, clearCache, saveCache } = await load('core/cache.js');
const { parseSpec, parseStep, loadSpec } = await load('core/spec.js');
const { PageDriver } = await load('drivers/page.js');
const { compareVisual } = await load('core/visual.js');
const { PNG } = requireFromCheckout('pngjs');
const { actionsToSteps } = await load('core/record.js');
const { aiStatus } = await load('core/ai.js');
const { explore } = await load('core/explore.js');
const { generateTest } = await load('core/generate.js');
const { initProject } = await load('core/init.js');
const { toMaestroFlow } = await load('core/maestro.js');
const appManifest = requireFromCheckout('./package.json');

test('the default install keeps Midscene adapters opt-in', async () => {
  const { midsceneEngines } = await load('drivers/util.js');
  const lock = requireFromCheckout('./package-lock.json');
  for (const name of Object.keys(midsceneEngines)) {
    assert.ok(appManifest.peerDependencies[name], name);
    assert.equal(appManifest.peerDependenciesMeta[name].optional, true, name);
    assert.equal(appManifest.dependencies[name], undefined, name);
    assert.equal(appManifest.optionalDependencies?.[name], undefined, name);
  }
  assert.deepEqual(Object.keys(lock.packages).filter(key => key.includes('node_modules/@midscene/')), []);
});

const fixture = () => fs.mkdtempSync(path.join(scratch, 'case-'));
const run = (cwd, ...args) => spawnSync(process.execPath, [cli, 'run', ...args], {
  cwd, env, encoding: 'utf8', timeout: 15000,
});
const broken = 'platform: web\nsteps:\n  - typo: 1\n';
const valid = 'platform: web\nsteps:\n  - wait: 1\n';

function startFixtureRepo(cwd) {
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd, env, encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 0, result.stderr || String(result.error));
  };
  git('init', '-q', '--template=');
  git('-c', 'user.email=fixture@example.invalid', '-c', 'user.name=Fixture',
    'commit', '-q', '--allow-empty', '-m', 'Empty baseline');
}

test('repeated cached taps still perform both actions', async () => {
  const cache = { data: {}, useCache: true, dirty: false, scope: 'tap-scope' };
  const calls = [];
  const driver = { aiTap: async prompt => { calls.push(prompt); } };
  const step = parseStep({ tap: 'plus' }, 0);
  const first = await executeStep(driver, step, cache, 'web');
  const second = await executeStep(driver, step, cache, 'web');
  assert.deepEqual(calls, ['plus', 'plus']);
  assert.equal(first.cached, undefined);
  assert.equal(second.cached, undefined);
});

test('a cached dry run cannot satisfy the next non-dry run', async t => {
  const cwd = fixture();
  const spec = parseSpec([
    'platform: web', 'cache: true', 'steps:',
    '  - act: add an item', '  - tap: plus',
    '  - query: { name: quantity, prompt: Read quantity }',
  ].join('\n'), path.join(cwd, 'quantity.yaml'));
  const calls = [];
  t.mock.method(PageDriver.prototype, 'init', async () => {});
  t.mock.method(PageDriver.prototype, 'close', async () => {});
  t.mock.method(PageDriver.prototype, 'aiAct', async () => { calls.push('act'); });
  t.mock.method(PageDriver.prototype, 'aiTap', async () => { calls.push('tap'); });
  t.mock.method(PageDriver.prototype, 'aiQuery', async () => { calls.push('query'); return 2; });
  assert.equal((await runSpec(spec, { cwd, dryRun: true })).status, 'passed');
  const result = await runSpec(spec, { cwd });
  assert.equal(result.status, 'passed');
  assert.deepEqual({ calls, quantity: result.queries?.quantity },
    { calls: ['act', 'tap', 'query'], quantity: 2 });
  // The non-dry run filled the cache, so only the query replays.
  const replay = await runSpec(spec, { cwd });
  assert.equal(replay.status, 'passed');
  assert.deepEqual(replay.steps.map(s => !!s.cached), [false, false, true]);
  assert.deepEqual({ calls, quantity: replay.queries?.quantity },
    { calls: ['act', 'tap', 'query', 'act', 'tap'], quantity: 2 });
  // Verify and reproduce paths pass cache:false and must call the driver again.
  const noReplay = await runSpec(spec, { cwd, cache: false });
  assert.equal(noReplay.status, 'passed');
  assert.deepEqual({ calls, quantity: noReplay.queries?.quantity },
    { calls: ['act', 'tap', 'query', 'act', 'tap', 'act', 'tap', 'query'], quantity: 2 });
});

test('query replay keeps separate answers when switching browsers and back', async t => {
  const cwd = fixture();
  const spec = parseSpec([
    'platform: web', 'cache: true', 'steps:',
    '  - query: { name: quantity, prompt: Read quantity }',
  ].join('\n'), path.join(cwd, 'quantity.yaml'));
  let calls = 0;
  t.mock.method(PageDriver.prototype, 'init', async () => {});
  t.mock.method(PageDriver.prototype, 'close', async () => {});
  t.mock.method(PageDriver.prototype, 'aiQuery', async () => ++calls);
  const read = browser => runSpec(spec, { cwd, browser });
  assert.equal((await read('chromium')).queries?.quantity, 1);
  assert.equal((await read('firefox')).queries?.quantity, 2);
  assert.equal((await read('chromium')).queries?.quantity, 1);
  assert.equal((await read('firefox')).queries?.quantity, 2);
  assert.equal(calls, 2);
  assert.equal(clearCache(cwd, spec.file), 2);
  assert.equal((await read('chromium')).queries?.quantity, 3);
});

test('a failed run cannot seed a retry with a wrong query answer', async t => {
  const cwd = fixture();
  const spec = parseSpec([
    'platform: web', 'cache: true', 'steps:',
    '  - query: { name: quantity, prompt: Read quantity }',
    'after:', '  - assert: "Quantity is {{quantity}}"',
  ].join('\n'), path.join(cwd, 'quantity.yaml'));
  let reads = 0;
  for (const name of ['init', 'close', 'screenshot', 'pageState']) {
    t.mock.method(PageDriver.prototype, name, async () => {});
  }
  t.mock.method(PageDriver.prototype, 'aiQuery', async () => ++reads);
  t.mock.method(PageDriver.prototype, 'aiAssert', async prompt => assert.equal(prompt, 'Quantity is 2'));
  const first = await runSpec(spec, { cwd });
  assert.equal(first.status, 'failed');
  assert.equal(first.queries.quantity, 1);
  assert.equal(fs.existsSync(cacheDir(cwd)), false);
  const retry = await runSpec(spec, { cwd });
  assert.equal(retry.status, 'passed');
  assert.equal(retry.queries.quantity, 2);
  const replay = await runSpec(spec, { cwd });
  assert.equal(replay.status, 'passed');
  assert.equal(replay.steps[0].cached, true);
  assert.equal(reads, 2);
});

test('CLI retries refresh stale answers even when an earlier run passed', () => {
  const cwd = fixture();
  fs.writeFileSync(path.join(cwd, 'quantity.yaml'), [
    'platform: web', 'cache: true', 'steps:',
    '  - query: { name: quantity, prompt: Read quantity }',
    '  - assert: "Quantity is {{quantity}}"',
  ].join('\n'));
  const mock = path.join(cwd, 'driver.mjs');
  fs.writeFileSync(mock, [
    `import { PageDriver } from ${JSON.stringify(pathToFileURL(path.join(dist, 'drivers/page.js')).href)};`,
    'const driver = PageDriver.prototype;',
    'driver.init = driver.close = driver.screenshot = driver.pageState = async () => {};',
    'driver.aiQuery = async () => process.env.QUANTITY;',
    'driver.aiAssert = async prompt => {',
    "  if (prompt !== 'Quantity is ' + process.env.QUANTITY) throw Error('Quantity changed');",
    '};',
  ].join('\n'));
  const check = (qty, ...flags) => {
    const res = spawnSync(process.execPath, [
      '--import', pathToFileURL(mock).href, cli, 'run', 'quantity.yaml', '--json', ...flags,
    ], { cwd, env: { ...env, QUANTITY: qty }, encoding: 'utf8', timeout: 15000 });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    return JSON.parse(res.stdout);
  };
  assert.equal(check('1').queries.quantity, '1');
  assert.equal(check('2', '--retries', '1').queries.quantity, '2');
  assert.equal(check('2').steps[0].cached, true);
});

test('a secret query is never written to the replay cache', async t => {
  const cwd = fixture();
  const spec = parseSpec([
    'platform: web', 'cache: true', 'steps:',
    '  - query: { name: code, prompt: Read code, secret: true }',
  ].join('\n'), path.join(cwd, 'private.yaml'));
  t.mock.method(PageDriver.prototype, 'init', async () => {});
  t.mock.method(PageDriver.prototype, 'close', async () => {});
  t.mock.method(PageDriver.prototype, 'aiQuery', async () => 'synthetic-marker');
  const result = await runSpec(spec, { cwd });
  assert.equal(result.status, 'passed');
  assert.equal(fs.existsSync(cacheDir(cwd)), false);
});

test('cache clear removes scoped and legacy files and preserves unrelated files', () => {
  const cwd = fixture();
  const dir = cacheDir(cwd);
  assert.equal(clearCache(cwd), 0);
  for (const file of ['a.yaml', 'b.yaml']) {
    for (const scope of ['', 'first', 'second']) saveCache(cacheFile(file, cwd, scope), {});
  }
  fs.writeFileSync(path.join(dir, 'notes.json'), '{}');
  fs.mkdirSync(path.join(dir, 'nested'));
  assert.equal(clearCache(cwd, 'a.yaml'), 3);
  assert.equal(clearCache(cwd, 'a.yaml'), 0);
  assert.ok(fs.existsSync(cacheFile('b.yaml', cwd, 'first')));
  assert.equal(clearCache(cwd), 3);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['nested', 'notes.json']);
});

test('a newly added invalid YAML test fails --changed', () => {
  const cwd = fixture();
  startFixtureRepo(cwd);
  fs.mkdirSync(path.join(cwd, 'tests'));
  fs.writeFileSync(path.join(cwd, 'tests', 'broken.yaml'), broken);
  const result = run(cwd, 'tests', '--dry-run', '--changed');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /broken\.yaml|typo/);
});

test('run --changed keeps invalid tests in JSON and JUnit', () => {
  const cwd = fixture();
  startFixtureRepo(cwd);
  fs.mkdirSync(path.join(cwd, 'tests'));
  fs.writeFileSync(path.join(cwd, 'tests', 'smoke.yaml'), valid);
  fs.writeFileSync(path.join(cwd, 'tests', 'broken.yaml'), broken);
  const result = run(cwd, 'tests', '--changed', '--dry-run', '--json', '--junit', 'report.xml');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const parsed = JSON.parse(result.stdout);
  const list = Array.isArray(parsed) ? parsed : [parsed];
  assert.ok(list.some((r) => r.file.endsWith('broken.yaml') && r.status === 'failed'));
  assert.ok(list.some((r) => r.file.endsWith('smoke.yaml') && r.status === 'passed'));
  const xml = fs.readFileSync(path.join(cwd, 'report.xml'), 'utf8');
  assert.match(xml, /broken/);
  assert.match(xml, /<(?:failure|error)\b/);

  fs.unlinkSync(path.join(cwd, 'tests', 'smoke.yaml'));
  const onlyBad = run(cwd, 'tests', '--changed', '--dry-run', '--json');
  assert.equal(onlyBad.status, 1, onlyBad.stdout + onlyBad.stderr);
  const badList = JSON.parse(onlyBad.stdout);
  const bad = Array.isArray(badList) ? badList : [badList];
  assert.ok(bad.some((r) => r.file.endsWith('broken.yaml') && r.status === 'failed'));
});

test('VS Code treats a nonzero CLI exit code as a failed run', () => {
  const { hasRunFailure } = requireFromCheckout('./ide/vscode/extension.js');
  assert.equal(hasRunFailure([{ status: 'passed' }], 0), false);
  assert.equal(hasRunFailure([{ status: 'passed' }], 1), true);
  assert.equal(hasRunFailure([{ status: 'failed' }], 0), true);
  assert.equal(hasRunFailure([], 0), true);
});

test('JSON and JUnit include invalid files alongside passing tests', () => {
  const cwd = fixture();
  fs.writeFileSync(path.join(cwd, 'smoke.yaml'), valid);
  fs.writeFileSync(path.join(cwd, 'broken.yaml'), broken);
  const result = run(cwd, 'smoke.yaml', 'broken.yaml', '--dry-run', '--json', '--junit', 'report.xml');
  assert.equal(result.status, 1);
  const json = JSON.stringify(JSON.parse(result.stdout));
  const xml = fs.readFileSync(path.join(cwd, 'report.xml'), 'utf8');
  assert.deepEqual({
    jsonHasBoth: json.includes('smoke') && json.includes('broken'),
    junitHasBoth: xml.includes('smoke') && xml.includes('broken'),
    junitHasError: /<(?:failure|error)\b/.test(xml),
  }, { jsonHasBoth: true, junitHasBoth: true, junitHasError: true });
});

test('a copied visual baseline detects a changed image in a different checkout', () => {
  const makeContext = () => {
    const cwd = fixture();
    fs.mkdirSync(path.join(cwd, 'artifacts'));
    return { cwd, runDir: cwd, spec: { file: path.join(cwd, 'tests', 'same.yaml') }, stepIndex: 1 };
  };
  const png = color => {
    const image = new PNG({ width: 2, height: 2 });
    image.data.fill(color);
    for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
    return PNG.sync.write(image);
  };
  const first = makeContext(), second = makeContext();
  const baseline = compareVisual({ ...first, updateBaselines: true }, 'cart', 0.1, png(0));
  const target = path.join(second.cwd, baseline.baselineRel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(first.cwd, baseline.baselineRel), target);
  assert.equal(compareVisual(first, 'cart', 0.1, png(255)).status, 'mismatch');
  assert.equal(compareVisual(second, 'cart', 0.1, png(255)).status, 'mismatch');
});

test('A text-only Ollama installation does not pass automatic vision setup', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).endsWith('/api/tags')) return Response.json({ models: [{ name: 'text-only' }] });
    if (String(url).endsWith('/api/show')) return Response.json({ capabilities: ['completion'] });
    throw new Error('Unexpected call');
  });
  const status = await aiStatus();
  assert.equal(status.ollama.running, true);
  assert.equal(status.configured, false);
});

test('Recording two clicks on a quantity button preserves both actions', () => {
  const click = { type: 'click', selector: '#increase' };
  const expected = { kind: 'click', selector: '#increase' };
  assert.deepEqual(actionsToSteps([click, { ...click }]), [expected, { ...expected }]);
});

// Real parsers, reporting and CLI. These controls must pass on the reviewed build.
test('the built CLI reports the manifest version', () => {
  const res = spawnSync(process.execPath, [cli, '--version'], { cwd: fixture(), env, encoding: 'utf8', timeout: 5000 });
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), 'ruvi ' + appManifest.version);
});

test('the bundled web example dry-runs and writes JSON, HTML, Markdown and XML', () => {
  const cwd = fixture();
  const file = path.join(checkout, 'examples/tests/web-demo.yaml');
  const res = run(cwd, file, '--dry-run', '--json', '--junit', 'out.xml');
  assert.equal(res.status, 0, res.stderr);
  const json = JSON.parse(res.stdout);
  assert.equal(json.dryRun, true);
  assert.equal(json.status, 'passed');
  assert.equal(json.steps.length, loadSpec(file).steps.length);
  for (const f of ['result.json', 'report.html', 'report.md']) {
    assert.ok(fs.statSync(path.join(cwd, 'runs', json.id, f)).size > 0);
  }
  assert.match(fs.readFileSync(path.join(cwd, 'out.xml'), 'utf8'), /failures="0"/);
});

test('normal CLI runs reject unknown steps', () => {
  const cwd = fixture();
  fs.writeFileSync(path.join(cwd, 'broken.yaml'), broken);
  const result = run(cwd, 'broken.yaml', '--dry-run');
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /typo/);
});

test('a failing step skips all later steps and reports the failure', async t => {
  const cwd = fixture();
  const spec = parseSpec('platform: web\nsteps:\n  - expectText: Ready\n  - click: Proceed\n', path.join(cwd, 'control.yaml'));
  t.mock.method(PageDriver.prototype, 'init', async () => {});
  t.mock.method(PageDriver.prototype, 'close', async () => {});
  t.mock.method(PageDriver.prototype, 'expectText', async () => { throw Error('Ready missing'); });
  t.mock.method(PageDriver.prototype, 'screenshot', async () => undefined);
  const result = await runSpec(spec, { cwd });
  assert.equal(result.status, 'failed');
  assert.deepEqual(result.steps.map(step => step.status), ['failed', 'skipped']);
  assert.match(result.steps[0].error, /Ready missing/);
});

test('the Android Maestro example translates to a launch and an assertion', () => {
  const flow = toMaestroFlow(loadSpec(path.join(checkout, 'examples/tests/android-maestro.yaml')));
  assert.match(flow, /launchApp/);
  assert.match(flow, /assertVisible/);
});

test('init preserves an existing test and workflow', () => {
  const cwd = fixture();
  initProject(cwd);
  const files = ['tests/example.yaml', '.github/workflows/ruvi.yml'];
  for (const file of files) fs.writeFileSync(path.join(cwd, file), 'handwritten');
  initProject(cwd);
  for (const file of files) assert.equal(fs.readFileSync(path.join(cwd, file), 'utf8'), 'handwritten');
});

test('init CI runs the generated suite in a consumer project', () => {
  const cwd = fixture();
  initProject(cwd);
  const workflow = fs.readFileSync(path.join(cwd, '.github/workflows/ruvi.yml'), 'utf8');
  assert.ok(fs.existsSync(path.join(cwd, 'tests/example.yaml')));
  const runLine = workflow.split('\n').find(line => /^\s*- run:.*\srun\s.*--junit/.test(line));
  assert.ok(runLine, 'Expected a test command writing a JUnit report');
  assert.match(runLine, /\srun\s+(?:\.\/)?tests(?:\/|\s|$)/);
  assert.doesNotMatch(runLine, /node dist\/cli\.js/);
});

test('redirecting --junit - produces a standalone XML document', () => {
  const cwd = fixture();
  fs.writeFileSync(path.join(cwd, 'good.yaml'), valid);
  const res = run(cwd, 'good.yaml', '--dry-run', '--junit', '-');
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout.trim(), /^(?:<\?xml|<testsuites?\b)/);
  assert.match(res.stdout.trim(), /<\/testsuites?>$/);
});

test('when all tests are quarantined --json still emits a parseable result', () => {
  const cwd = fixture();
  fs.writeFileSync(path.join(cwd, 'check.yaml'), valid);
  fs.mkdirSync(path.join(cwd, '.ruvi'));
  fs.writeFileSync(path.join(cwd, '.ruvi/config.yaml'), 'quarantine:\n  - check.yaml\n');
  const result = run(cwd, 'check.yaml', '--dry-run', '--json');
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotThrow(() => JSON.parse(result.stdout));
});

test('MCP initialize returns the same version as the installed package', () => {
  const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n';
  const response = spawnSync(process.execPath, [cli, 'mcp'], {
    cwd: fixture(), env, input, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(response.status, 0, response.stderr);
  assert.equal(JSON.parse(response.stdout).result.serverInfo.version, appManifest.version);
});

// Model and browser doubles make each planner and retry decision deterministic.
function simulatePage(t, replies, { blockedStart = -1, failCheck = false } = {}) {
  const cwd = fixture();
  const settings = {
    MIDSCENE_MODEL_NAME: 'test-vision',
    MIDSCENE_MODEL_BASE_URL: 'http://127.0.0.1:1/v1',
  };
  Object.assign(process.env, settings);
  t.after(() => { for (const k of Object.keys(settings)) delete process.env[k]; });
  let starts = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(String(url), settings.MIDSCENE_MODEL_BASE_URL + '/chat/completions');
    const reply = replies.shift();
    assert.ok(reply, 'Unexpected model request');
    return Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }] });
  });
  const mock = (name, fn) => t.mock.method(PageDriver.prototype, name, fn);
  mock('init', async () => { if (++starts === blockedStart) throw Error('Test browser failed to start'); });
  mock('snapshot', async () => ({ url: 'shop.html', title: 'Shop', text: 'Cart', elements: [] }));
  mock('screenshot', async () => undefined);
  mock('close', async () => {});
  mock('click', async () => {});
  mock('expectText', async () => {
    if (typeof failCheck === 'function') await failCheck();
    else if (failCheck) throw Error('Missing order confirmation');
  });
  return { cwd, target: { url: 'shop.html' }, platform: 'web', brief: 'Verify an order is confirmed' };
}
const plan = (...steps) => ({ cases: [{ title: 'Order', goal: 'Verify confirmation', steps }] });
const check = { expectText: 'Thanks' };

test('a valid Explore case runs its check', async t => {
  const result = await explore(simulatePage(t, [plan(check)]));
  assert.equal(result.status, 'passed');
  assert.equal(result.cases[0].steps[0].step.kind, 'expectText');
});

test('Explore reports an error when no case can start after the probe', async t => {
  const settings = simulatePage(t, [plan(check)], { blockedStart: 2 });
  const result = await explore(settings);
  assert.notEqual(result.status, 'passed', JSON.stringify(result.cases));
});

test('a browser startup failure cannot confirm a previous assertion failure', async t => {
  const settings = simulatePage(t, [plan(check), { isBug: true, title: 'Missing confirmation' }],
    { blockedStart: 3, failCheck: true });
  const result = await explore(settings);
  assert.equal(result.bugs.length, 1);
  assert.notEqual(result.bugs[0].confidence, 'confirmed', JSON.stringify(result.bugs[0]));
  assert.notEqual(result.bugs[0].reproduced, true);
});

for (const scenario of ['truncated', 'malformed']) {
  test('Explore never passes a case with a ' + scenario + ' final check', async t => {
    const steps = [{ click: '#buy' }, scenario === 'truncated' ? check : { expectText: {} }];
    const settings = simulatePage(t, [plan(...steps)]);
    const result = await explore({ ...settings, maxSteps: scenario === 'truncated' ? 1 : 2 });
    if (result.status === 'passed') {
      const passedCheck = result.cases.some(c => c.steps.some(step =>
        step.status === 'passed' && /^(assert|expect)/.test(step.step.kind)));
      assert.ok(passedCheck, JSON.stringify(result.cases));
    }
  });
}

test('generate never silently drops a malformed final assertion', async t => {
  const { cwd } = simulatePage(t, [{ name: 'Order', steps: [{ click: '#buy' }, { expectText: {} }] }]);
  let file;
  try {
    file = await generateTest({ cwd, url: 'shop.html' });
  } catch (err) {
    assert.match(err.message, /step|check|assert|model|expect/i);
    return;
  }
  assert.ok(file.steps.some(s => /^(assert|expect)/.test(s.kind)), JSON.stringify(file.steps));
});

test('generate preserves a manually written output file without explicit overwrite', async t => {
  const { cwd } = simulatePage(t, [{ name: 'Order', steps: [{ click: '#buy' }, { wait: 1 }, check] }]);
  const out = path.join(cwd, 'handwritten.yaml');
  fs.writeFileSync(out, valid);
  try {
    await generateTest({ cwd, url: 'shop.html', out });
  } catch (err) {
    assert.match(err.message, /exist|overwrite|force/i);
  }
  assert.equal(fs.readFileSync(out, 'utf8'), valid);
});

test('dry-run Explore never sends branch, file or PR writes', async t => {
  const cwd = fixture();
  const config = { GITHUB_TOKEN: 'fixture', GITHUB_API_URL: 'https://fixture.invalid', GITHUB_REPOSITORY: 'stub/repo' };
  Object.assign(process.env, config);
  t.after(() => { for (const k of Object.keys(config)) delete process.env[k]; });
  const writes = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const p = new URL(url).pathname;
    if (init.method !== 'GET') writes.push(init.method + ' ' + p);
    return Response.json({ default_branch: 'main', object: { sha: 'fixture' }, number: 1 });
  });
  try {
    await explore({ cwd, platform: 'web', target: { url: 'shop.html' }, brief: 'Order', dryRun: true, openPr: true });
  } catch (err) {
    assert.match(err.message, /dry.run|simulat/i);
  }
  assert.deepEqual(writes, []);
});

test('the introductory install guide YAML is accepted by the shipped parser', () => {
  const text = fs.readFileSync(path.join(checkout, 'docs/install.md'), 'utf8');
  const block = text.match(/^```yaml\s*\n([\s\S]+?)\n```/m);
  assert.ok(block, 'Expected a YAML quick start');
  assert.doesNotThrow(() => parseSpec(block[1], 'quickstart.yaml'));
});

test('the documented load-time validation rejects misspelled target fields', () => {
  const yaml = 'platform: web\ntarget:\n  urll: shop.html\nsteps:\n  - wait: 1\n';
  assert.throws(() => parseSpec(yaml, 'typo.yaml'), /urll|target|url/i);
});

test('the VS Code diagnostic points to the failed use of a repeated selector', () => {
  const { buildDiagnostics } = requireFromCheckout('./ide/vscode/extension.js');
  const text = 'platform: web\nsteps:\n  - click: "#save"\n  - expectHidden: "#save"\n';
  const step = parseSpec(text, 'save.yaml').steps[1];
  const [diag] = buildDiagnostics(text, [{ steps: [{ index: 2, status: 'failed', step, error: 'Still visible' }] }]);
  assert.equal(diag.line, 3, 'Expected line 4, using zero-based offsets');
});

test('a malformed AI test selection retains the changed test', async t => {
  const { affectedTestsWithAi } = await load('core/ai-select.js');
  const { cwd } = simulatePage(t, [{ unexpected: 'unusable answer' }]);
  startFixtureRepo(cwd);
  const tests = path.join(cwd, 'tests');
  fs.mkdirSync(tests);
  fs.writeFileSync(path.join(tests, 'new.yaml'), valid);
  const picked = await affectedTestsWithAi('HEAD', tests, cwd);
  assert.deepEqual(picked.tests.map(x => x.file), ['tests/new.yaml']);
});

test('Explore never confirms a bug when triage does not say isBug true', async t => {
  const settings = simulatePage(t, [plan(check), { title: 'Maybe', severity: 'high' }], { failCheck: true });
  const result = await explore(settings);
  assert.equal(result.status, 'failed');
  assert.equal(result.bugs.length, 0);
});

test('Explore does not confirm when the second failure has a different error', async t => {
  let checks = 0;
  const settings = simulatePage(t, [plan(check), { isBug: true, title: 'Check fails' }], {
    failCheck: () => {
      checks++;
      throw Error(checks === 1 ? 'Missing order confirmation' : 'The page says: order saved');
    },
  });
  const result = await explore(settings);
  assert.equal(result.bugs.length, 1);
  assert.notEqual(result.bugs[0].confidence, 'confirmed');
  assert.notEqual(result.bugs[0].reproduced, true);
});

test('Explore never confirms a repeated browser failure as a product bug', async t => {
  const settings = simulatePage(t, [plan(check), { isBug: true, title: 'Browser failure' }], {
    failCheck: () => {
      throw Error('Target page, context or browser has been closed');
    },
  });
  const result = await explore(settings);
  assert.equal(result.status, 'failed');
  assert.equal(result.bugs.length, 0);
});

test('Explore does not confirm when two failures match only on the first line', async t => {
  let checks = 0;
  const settings = simulatePage(t, [plan(check), { isBug: true, title: 'Check fails' }], {
    failCheck: () => {
      checks++;
      throw Error(
        checks === 1
          ? 'TimeoutError: locator.waitFor: Timeout 2000ms exceeded.\nCall log:\n  - waiting for getByText("Saved")'
          : 'TimeoutError: locator.waitFor: Timeout 2000ms exceeded.\nCall log:\n  - waiting for getByText("Pending")',
      );
    },
  });
  const result = await explore(settings);
  assert.equal(result.bugs.length, 1);
  assert.notEqual(result.bugs[0].confidence, 'confirmed');
  assert.notEqual(result.bugs[0].reproduced, true);
});

for (const [label, message] of [
  ['Target closed', 'page.click: Target closed'],
  ['destroyed context', 'Execution context was destroyed, most likely because of a navigation'],
]) {
  test('Explore treats a browser failure as infrastructure: ' + label, async t => {
    const settings = simulatePage(t, [plan(check), { isBug: true, title: 'Browser failure' }], {
      failCheck: () => { throw Error(message); },
    });
    const result = await explore(settings);
    assert.equal(result.status, 'failed');
    assert.equal(result.bugs.length, 0);
  });
}

test('a matching second failure can be confirmed and exported without a tracker', async t => {
  const settings = simulatePage(t, [plan(check), { isBug: true, title: 'Missing confirmation' }], { failCheck: true });
  const result = await explore(settings);
  assert.equal(result.status, 'failed');
  assert.equal(result.bugs[0].confidence, 'confirmed');
  const res = spawnSync(process.execPath, [cli, 'export', 'latest', '--json'], {
    cwd: settings.cwd, env, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(res.status, 0, res.stderr);
  const summary = JSON.parse(res.stdout);
  assert.equal(summary.bugs, 1);
  const saved = (name) => fs.readFileSync(path.join(settings.cwd, 'explores', result.id, 'exports', name), 'utf8');
  assert.equal(JSON.parse(saved('bugs.json')).bugs[0].title, 'Missing confirmation');
  assert.match(saved('BUG-1.md'), /Missing confirmation/);
  assert.match(saved('bugs.md'), /Missing confirmation/);
});

test('module variables expand from the caller and recursive modules are rejected', () => {
  const cwd = fixture();
  const module = path.join(cwd, 'modules', 'search.yaml');
  const file = path.join(cwd, 'search-test.yaml');
  fs.mkdirSync(path.dirname(module));
  fs.writeFileSync(file, 'platform: web\nsteps:\n  - use: { module: search, vars: { item: Monitor } }\n');
  fs.writeFileSync(module, 'steps:\n  - expectText: "{{item}}"\n');
  assert.deepEqual(loadSpec(file).steps, [{ kind: 'expectText', text: 'Monitor' }]);
  fs.writeFileSync(module, 'steps:\n  - use: search\n');
  assert.throws(() => loadSpec(file), /itself|cycle|circular|recurs/i);
});

test('simulated email variables reach a later step without contacting an inbox', async () => {
  const cache = { data: {}, useCache: false, dirty: false };
  const saved = await executeStep({}, parseStep({ email: { name: 'note' } }, 0), cache, 'web', { dryRun: true });
  const seen = [];
  const driver = { fill: async (selector, value) => seen.push([selector, value]) };
  const step = parseStep({ fill: { selector: '#note', value: '{{note}}' } }, 1);
  await executeStep(driver, step, cache, 'web', { vars: { [saved.queryName]: saved.value } });
  assert.deepEqual(seen, [['#note', 'dry-run']]);
});

test('ruvi inbox rejects bad Host, cross-origin writes, wrong content types and oversize bodies', async () => {
  const { startInbox } = await load('core/inbox.js');
  const prevToken = process.env.RUVI_INBOX_TOKEN;
  delete process.env.RUVI_INBOX_TOKEN;
  const inbox = await startInbox({ smtpPort: 0, httpPort: 0 });
  try {
    const base = `http://127.0.0.1:${inbox.httpPort}`;
    const jsonPost = (pathname, body, headers = {}) => originalFetch(base + pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    // Normal JSON posts still work.
    assert.equal((await jsonPost('/api/sms', { from: '+15550100', to: '+15550101', text: 'Code 111111' })).status, 201);
    assert.equal((await jsonPost('/api/messages', { from: 'a@example.com', to: 'b@example.com', subject: 'Hi', text: 'Hello' })).status, 201);
    // Same-origin Origin header is allowed.
    assert.equal((await jsonPost('/api/sms', { from: '+15550100', to: '+15550101', text: 'Code 222222' }, { origin: base })).status, 201);
    // Twilio form post still works.
    const smsForm = await originalFetch(base + '/api/sms', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body: new URLSearchParams({ From: '+15550100', To: '+15550101', Body: 'Form code 333333' }).toString(),
    });
    assert.equal(smsForm.status, 201);
    // Mailgun/SendGrid style form post still works.
    const mailForm = await originalFetch(base + '/api/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ from: 'a@example.com', to: 'b@example.com', subject: 'Form', text: 'Form email' }).toString(),
    });
    assert.equal(mailForm.status, 201);
    // Cross-origin state-changing request is blocked before content-type handling.
    const cross = await originalFetch(base + '/api/sms', {
      method: 'POST',
      headers: { 'content-type': 'text/plain', origin: 'https://evil.example' },
      body: 'From=%2B15550100&To=%2B15550101&Body=Fake%20code%20999999',
    });
    assert.equal(cross.status, 403);
    // text/plain JSON/form posts without Origin are rejected.
    const plain = await originalFetch(base + '/api/sms', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'From=%2B15550100&To=%2B15550101&Body=Fake%20code%20999999',
    });
    assert.equal(plain.status, 415);
    // Unknown Host header is rejected.
    const hostStatus = await new Promise((resolve, reject) => {
      const req = http.request(`${base}/api/messages`, { headers: { Host: 'evil.example' } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(hostStatus, 421);
    // Oversize body returns 413.
    const big = await jsonPost('/api/messages', { subject: 'Big', text: 'x'.repeat(3_000_000) });
    assert.equal(big.status, 413);
    // No fake message was stored.
    const smsList = await (await originalFetch(base + '/api/sms')).json();
    assert.equal(smsList.messages.some((m) => /Fake code/.test(m.text)), false);
    assert.ok(smsList.messages.some((m) => m.text === 'Form code 333333'));
  } finally {
    await inbox.close();
    if (prevToken === undefined) delete process.env.RUVI_INBOX_TOKEN;
    else process.env.RUVI_INBOX_TOKEN = prevToken;
  }
});

test('a shard with only quarantined tests fails instead of passing silently', () => {
  const cwd = fixture();
  fs.writeFileSync(path.join(cwd, 'one.yaml'), valid);
  fs.writeFileSync(path.join(cwd, 'two.yaml'), valid);
  fs.mkdirSync(path.join(cwd, '.ruvi'));
  fs.writeFileSync(path.join(cwd, '.ruvi/config.yaml'), 'quarantine:\n  - one.yaml\n');
  const results = ['1/2', '2/2'].map((shard) => run(cwd, 'one.yaml', 'two.yaml', '--dry-run', '--shard', shard, '--json'));
  assert.deepEqual(results.map((r) => r.status).sort(), [0, 1]);
  const ran = results
    .filter((r) => r.status === 0)
    .flatMap((r) => {
      const parsed = JSON.parse(r.stdout);
      return (Array.isArray(parsed) ? parsed : [parsed]).map((x) => x.file);
    });
  assert.deepEqual(ran, ['two.yaml']);
});

test('sharded --changed reports each invalid test once and only its own shard fails', () => {
  const cwd = fixture();
  startFixtureRepo(cwd);
  fs.mkdirSync(path.join(cwd, 'tests'));
  for (const name of ['alpha', 'beta', 'gamma']) fs.writeFileSync(path.join(cwd, 'tests', name + '.yaml'), valid);
  fs.writeFileSync(path.join(cwd, 'tests', 'broken.yaml'), broken);
  const list = item => (Array.isArray(item) ? item : [item]);
  const runs = ['1/3', '2/3', '3/3'].map((shard) => {
    const result = run(cwd, 'tests', '--changed', '--dry-run', '--json', '--shard', shard);
    assert.ok(result.stdout.trim().startsWith('[') || result.stdout.trim().startsWith('{'), result.stderr);
    return { shard, status: result.status, rows: list(JSON.parse(result.stdout)) };
  });
  const all = runs.flatMap((r) => r.rows);
  assert.deepEqual(all.map((r) => path.basename(r.file)).sort(), ['alpha.yaml', 'beta.yaml', 'broken.yaml', 'gamma.yaml']);
  assert.equal(all.filter((r) => r.file.endsWith('broken.yaml')).length, 1);
  const failedRuns = runs.filter((r) => r.status !== 0);
  assert.equal(failedRuns.length, 1);
  assert.ok(failedRuns[0].rows.some((r) => r.file.endsWith('broken.yaml') && r.status === 'failed'));
});

test('sharded --changed with only an invalid test still writes the JSON failure', () => {
  const cwd = fixture();
  startFixtureRepo(cwd);
  fs.mkdirSync(path.join(cwd, 'tests'));
  fs.writeFileSync(path.join(cwd, 'tests', 'broken.yaml'), broken);
  const result = run(cwd, 'tests', '--changed', '--dry-run', '--json', '--shard', '1/1');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const parsed = JSON.parse(result.stdout);
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  assert.ok(rows.some((r) => r.file.endsWith('broken.yaml') && r.status === 'failed'));
});

test('a sharded run does not run the same test twice when it is named twice', () => {
  const cwd = fixture();
  fs.writeFileSync(path.join(cwd, 'one.yaml'), valid);
  fs.writeFileSync(path.join(cwd, 'two.yaml'), valid);
  const rows = [];
  for (const shard of ['1/2', '2/2']) {
    const result = run(cwd, 'one.yaml', 'two.yaml', 'one.yaml', '--dry-run', '--json', '--shard', shard);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const parsed = JSON.parse(result.stdout);
    rows.push(...(Array.isArray(parsed) ? parsed : [parsed]).map((r) => r.file));
  }
  assert.deepEqual(rows.sort(), ['one.yaml', 'two.yaml']);
});

test('--ai test selection cannot be combined with --shard', () => {
  const result = run(fixture(), 'tests', '--changed', '--ai', '--shard', '1/2', '--dry-run');
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /--ai cannot be combined with --shard/);
});

test('a closed page cannot satisfy expectNotText', async () => {
  const driver = new PageDriver('web');
  driver.ctx = { timeoutMs: 80 };
  driver.page = {
    isClosed: () => true,
    locator: () => ({
      innerText: async () => { throw new Error('Target page, context or browser has been closed'); },
    }),
  };
  await assert.rejects(() => driver.expectNotText('Error message'), /closed/i);
});

test('a closed page cannot satisfy expectHidden', async () => {
  const driver = new PageDriver('web');
  driver.ctx = { timeoutMs: 80 };
  driver.page = {
    isClosed: () => true,
    locator: () => ({
      first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
    }),
  };
  await assert.rejects(() => driver.expectHidden('#spinner'), /closed/i);
});

test('two shards of two tests cover each file once', () => {
  const cwd = fixture();
  for (const name of ['one', 'two']) fs.writeFileSync(path.join(cwd, name + '.yaml'), valid);
  const seen = ['1/2', '2/2'].map(shard => {
    const result = run(cwd, 'one.yaml', 'two.yaml', '--dry-run', '--shard', shard, '--json');
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).file;
  });
  assert.deepEqual(seen.sort(), ['one.yaml', 'two.yaml']);
});

test('MCP exposes list, run, generate, explore and model status over stdio', () => {
  const input = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n';
  const response = spawnSync(process.execPath, [cli, 'mcp'], {
    cwd: fixture(), env, input, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(response.status, 0, response.stderr);
  const names = JSON.parse(response.stdout).result.tools.map(t => t.name);
  for (const suffix of ['list_tests', 'run_test', 'generate_test', 'explore', 'model_status']) {
    assert.ok(names.includes('ruvi_' + suffix));
  }
});
