import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { PNG } from 'pngjs';
import { recordHistory, testStats } from '../dist/core/health.js';
import { executeStep, runSpec } from '../dist/core/runner.js';
import { parseSpec, parseStep } from '../dist/core/spec.js';
import { compareVisual, baselineFile } from '../dist/core/visual.js';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-runner-'));
}

function fakeDriver(overrides = {}) {
  return {
    platform: 'web',
    async init() {},
    async close() {},
    async screenshot() {
      return undefined;
    },
    hasAi() {
      return true;
    },
    ...overrides,
  };
}

const emptyCache = () => ({ data: {}, useCache: true, dirty: false });

test('--heal never heals expectVisible or expectHidden', async () => {
  let healCalls = 0;
  const driver = fakeDriver({
    async expectVisible() {
      throw new Error('element is gone');
    },
    async expectHidden() {
      throw new Error('still visible');
    },
    async heal() {
      healCalls++;
      return { from: '#gone', to: '#other', reason: 'test' };
    },
  });
  await assert.rejects(executeStep(driver, parseStep({ expectVisible: '#gone' }, 0), emptyCache(), 'web', { heal: true }), /element is gone/);
  await assert.rejects(executeStep(driver, parseStep({ expectHidden: '#gone' }, 0), emptyCache(), 'web', { heal: true }), /still visible/);
  assert.equal(healCalls, 0);
});

test('--heal still repairs click selectors', async () => {
  const clicked = [];
  const driver = fakeDriver({
    async click(selector) {
      if (selector === '#old') throw new Error('no match');
      clicked.push(selector);
    },
    async heal() {
      return { from: '#old', to: '#new' };
    },
  });
  const out = await executeStep(driver, parseStep({ click: '#old' }, 0), emptyCache(), 'web', { heal: true });
  assert.deepEqual(clicked, ['#new']);
  assert.equal(out.healed.to, '#new');
});

test('replay cache runs a matching saved AI step without the driver', async () => {
  let acted = 0;
  const driver = fakeDriver({
    async aiAct() {
      acted++;
    },
  });
  const cache = { ...emptyCache(), scope: 'scope-a' };
  const step = parseStep({ act: 'Add the cheapest headphones to the cart' }, 0);
  const first = await executeStep(driver, step, cache, 'web');
  assert.equal(acted, 1);
  assert.equal(first.cached, undefined);
  assert.equal(cache.dirty, true);
  const second = await executeStep(driver, step, cache, 'web');
  assert.equal(acted, 1);
  assert.equal(second.cached, true);
});

test('replay cache ignores a changed scope, a changed step, and old-style entries', async () => {
  let acted = 0;
  let tapped = 0;
  const driver = fakeDriver({
    async aiAct() {
      acted++;
    },
    async aiTap() {
      tapped++;
    },
  });
  const cache = { ...emptyCache(), scope: 'scope-a' };
  // Old-style entries without a scoped key are ignored.
  cache.data['old-key'] = { value: undefined, savedAt: new Date().toISOString() };
  await executeStep(driver, parseStep({ act: 'Add item' }, 0), cache, 'web');
  assert.equal(acted, 1);
  // A changed test fingerprint (scope) calls the driver again.
  const changed = await executeStep(driver, parseStep({ act: 'Add item' }, 0), { ...cache, scope: 'scope-b' }, 'web');
  assert.equal(acted, 2);
  assert.equal(changed.cached, undefined);
  // A different AI step kind with the same prompt does not hit the act entry.
  await executeStep(driver, parseStep({ tap: 'Add item' }, 0), cache, 'web');
  assert.equal(tapped, 1);
  // Without a scope the cache never replays.
  await executeStep(driver, parseStep({ act: 'Add item' }, 0), emptyCache(), 'web');
  assert.equal(acted, 3);
});

test('a dry run neither reads nor fills the replay cache', async () => {
  let acted = 0;
  const driver = fakeDriver({
    async aiAct() {
      acted++;
    },
  });
  const cache = { ...emptyCache(), scope: 'scope-dry' };
  const step = parseStep({ act: 'Add item' }, 0);
  await executeStep(driver, step, cache, 'web');
  assert.equal(acted, 1);
  const dry = await executeStep(driver, step, cache, 'web', { dryRun: true });
  assert.equal(acted, 2);
  assert.equal(dry.cached, undefined);
  assert.equal(Object.keys(cache.data).length, 1);
});

test('visual step fails when the baseline is missing and requireBaselines is on', () => {
  const cwd = tmpDir();
  const specFile = path.join(cwd, 'tests', 'v.yaml');
  const png = new PNG({ width: 2, height: 2 });
  png.data.fill(255);
  const shot = PNG.sync.write(png);
  const base = { spec: { file: specFile }, cwd, runDir: path.join(cwd, 'runs', 'r1'), stepIndex: 1 };
  const missing = compareVisual({ ...base, requireBaselines: true }, 'home', 0.1, shot);
  assert.equal(missing.status, 'missing');
  assert.equal(fs.existsSync(baselineFile(specFile, 'home', cwd)), false);
  const created = compareVisual({ ...base, requireBaselines: false }, 'home', 0.1, shot);
  assert.equal(created.status, 'baseline-created');
  const match = compareVisual({ ...base, requireBaselines: true }, 'home', 0.1, shot);
  assert.equal(match.status, 'match');
});

test('a single regression and fix is not flagged as flaky', () => {
  const cwd = tmpDir();
  const mk = (status, at) => ({
    id: `r-${at}`,
    name: 'T',
    platform: 'web',
    file: 'tests/t.yaml',
    status,
    dryRun: false,
    startedAt: at,
    endedAt: at,
    durationMs: 1,
    steps: [],
    artifactsDir: '',
  });
  recordHistory(cwd, mk('passed', '2026-01-01T00:00:00Z'));
  recordHistory(cwd, mk('failed', '2026-01-01T00:01:00Z'));
  recordHistory(cwd, mk('passed', '2026-01-01T00:02:00Z'));
  assert.equal(testStats(cwd)[0].flaky, false);
  recordHistory(cwd, mk('failed', '2026-01-01T00:03:00Z'));
  recordHistory(cwd, mk('passed', '2026-01-01T00:04:00Z'));
  recordHistory(cwd, mk('failed', '2026-01-01T00:05:00Z'));
  assert.equal(testStats(cwd)[0].flaky, true);
});

test('secret values are redacted from results and reports', async () => {
  const cwd = tmpDir();
  const pageUrl = pathToFileURL(path.resolve('examples/demo-app/index.html')).href;
  const file = path.join(cwd, 'secret.yaml');
  const yaml = `name: Secret check
platform: web
target:
  url: ${pageUrl}
steps:
  - fill: { selector: "#search", value: "SuperSecret123", secret: true }
  - expectVisible: "#search"
`;
  fs.writeFileSync(file, yaml);
  const spec = parseSpec(yaml, file);
  const result = await runSpec(spec, { cwd });
  assert.equal(result.status, 'passed');
  assert.equal(result.steps[0].status, 'passed');
  const json = fs.readFileSync(path.join(cwd, 'runs', result.id, 'result.json'), 'utf8');
  const md = fs.readFileSync(path.join(cwd, 'runs', result.id, 'report.md'), 'utf8');
  const html = fs.readFileSync(path.join(cwd, 'runs', result.id, 'report.html'), 'utf8');
  for (const text of [JSON.stringify(result), json, md, html]) {
    assert.equal(text.includes('SuperSecret123'), false);
  }
  assert.match(result.steps[0].title, /\*\*\*/);
});

test('masking a short field preserves run identifiers, timestamps and step status', async t => {
  const cwd = tmpDir();
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const spec = parseSpec('platform: web\nsteps:\n  - select: { selector: "#items", value: "2", secret: true }\n',
    path.join(cwd, 'quantity.yaml'));
  const run = await runSpec(spec, { cwd, dryRun: true });
  assert.deepEqual(fs.readdirSync(path.join(cwd, 'runs')), [run.id]);
  assert.ok(Number.isFinite(Date.parse(run.startedAt)) && Number.isFinite(Date.parse(run.endedAt)));
  assert.equal(run.steps[0].step.value, '***');
  assert.equal(run.steps[0].status, 'passed');
});

test('visual checks reject unknown fields and keep distinct non-Latin screen names', () => {
  assert.throws(() => parseStep({ visual: { name: 'home', theshold: 0 } }, 0), /unknown field/);
  const file = path.resolve('shop.yaml');
  assert.notEqual(baselineFile(file, '购物车', process.cwd()), baselineFile(file, '首页', process.cwd()));
});
