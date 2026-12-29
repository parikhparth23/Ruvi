import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { PNG } from 'pngjs';
import { PageDriver } from '../dist/drivers/page.js';
import { recordHistory, testStats } from '../dist/core/health.js';
import { addMemory, clearMemory, forgetMemory, loadMemory, memorySection } from '../dist/core/memory.js';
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

test('only non-secret queries replay at the same step, scope and prompt', async () => {
  const cache = { ...emptyCache(), scope: 'scope-a' };
  let calls = 0;
  const driver = fakeDriver({ async aiQuery() { return ++calls; } });
  const query = { kind: 'query', prompt: 'Read quantity', name: 'qty' };
  const read = (stepIndex, step = query, dryRun = false) =>
    executeStep(driver, step, cache, 'web', { visual: { stepIndex }, dryRun });
  assert.equal((await read(1)).value, 1);
  assert.equal((await read(1)).cached, true);
  assert.equal((await read(2)).value, 2);
  assert.equal((await read(1, { ...query, prompt: 'Price' })).value, 3);
  assert.equal((await read(1, query, true)).value, 4);
  assert.equal((await read(1)).value, 1);
  cache.scope = 'scope-b';
  assert.equal((await read(1)).value, 5);
  const before = JSON.stringify(cache);
  assert.equal((await read(1, { ...query, secret: true })).value, 6);
  assert.equal(JSON.stringify(cache), before);
});

test('replay cannot bypass actions or turn a failing assertion into a pass', async () => {
  const cache = { ...emptyCache(), scope: 'scope-a' };
  let count = 0;
  const driver = fakeDriver({
    async aiAct() { count++; },
    async aiInput() { count++; },
    async aiAssert() { if (count > 2) throw new Error('changed'); },
  });
  const run = async () => {
    await executeStep(driver, { kind: 'act', prompt: 'Add' }, cache, 'web');
    await executeStep(driver, { kind: 'input', prompt: 'Qty', value: '1' }, cache, 'web');
    await executeStep(driver, { kind: 'assert', prompt: 'Available' }, cache, 'web');
  };
  await run();
  await assert.rejects(run(), /changed/);
  assert.equal(cache.dirty, false);
});

test('a long memory prompt keeps the newest complete notes with their labels', () => {
  const cwd = tmpDir();
  const notes = Array.from({ length: 20 }, (_, i) => ('note ' + i + ' ').padEnd(400, 'x'));
  for (const note of notes) addMemory('note', note, cwd);
  const section = memorySection(cwd);
  assert.deepEqual(section.trim().split('\n').slice(1), notes.slice(-7).map(note => '- [note] ' + note));
  assert.equal(memorySection(cwd, 0), '');
  assert.throws(() => forgetMemory(cwd, 'n'), /multiple/i);
  assert.deepEqual(loadMemory(cwd).map(entry => entry.text), notes);
});

test('memory forget removes one entry by id prefix or text', () => {
  const cwd = tmpDir();
  addMemory('note', 'Use the staging tenant for coupon tests', cwd);
  const kept = addMemory('note', 'Always open the cart before checkout', cwd);
  const removed = forgetMemory(cwd, kept.id.slice(0, 8));
  assert.equal(removed.length, 1);
  assert.deepEqual(loadMemory(cwd).map((e) => e.text), ['Use the staging tenant for coupon tests']);
  assert.equal(forgetMemory(cwd, 'staging tenant').length, 1);
  assert.equal(loadMemory(cwd).length, 0);
  assert.equal(forgetMemory(cwd, '').length, 0);
});

test('forget preserves ambiguous entries and prioritizes an ID over text', () => {
  const cwd = tmpDir();
  const first = addMemory('note', 'coupon code', cwd);
  const second = addMemory('note', 'coupon ' + first.id, cwd);
  assert.throws(() => forgetMemory(cwd, 'coupon'), /multiple/i);
  assert.equal(loadMemory(cwd).length, 2);
  assert.deepEqual(forgetMemory(cwd, first.id), [first]);
  assert.deepEqual(loadMemory(cwd), [second]);
});

test('a passing run after a saved failure records a fix in memory', async (t) => {
  const cwd = tmpDir();
  fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true });
  fs.mkdirSync(path.join(cwd, '.ruvi'), { recursive: true });
  fs.writeFileSync(
    path.join(cwd, '.ruvi', 'last-failure.json'),
    JSON.stringify({ file: 'tests/fix.yaml', step: 'click #pay' }),
  );
  const spec = parseSpec('platform: web\nname: Fix check\nsteps:\n  - wait: 1\n', path.join(cwd, 'tests', 'fix.yaml'));
  t.mock.method(PageDriver.prototype, 'init', async () => {});
  t.mock.method(PageDriver.prototype, 'close', async () => {});
  const result = await runSpec(spec, { cwd });
  assert.equal(result.status, 'passed');
  const fix = loadMemory(cwd).find((e) => e.kind === 'fix');
  assert.ok(fix, 'expected a fix memory entry');
  assert.match(fix.text, /now passes/);
  assert.match(fix.text, /click #pay/);
  forgetMemory(cwd, fix.id);
  await runSpec(spec, { cwd });
  assert.equal(loadMemory(cwd).some(e => e.kind === 'fix'), false);
  fs.writeFileSync(path.join(cwd, '.ruvi', 'last-failure.json'),
    JSON.stringify({ file: result.file, specHash: result.specHash }));
  await runSpec(spec, { cwd, browser: 'firefox' });
  assert.equal(loadMemory(cwd).some(e => e.kind === 'fix'), false);
  await runSpec(spec, { cwd });
  assert.equal(loadMemory(cwd).some(e => e.kind === 'fix'), true);
});

test('each saved failure produces at most one fix, even after forgetting or clearing memory', async (t) => {
  const cwd = tmpDir();
  const failure = path.join(cwd, '.ruvi', 'last-failure.json');
  fs.mkdirSync(path.dirname(failure), { recursive: true });
  const spec = parseSpec('platform: web\nname: Pay\nsteps:\n  - wait: 1\n', path.join(cwd, 'pay.yaml'));
  t.mock.method(PageDriver.prototype, 'init', async () => {});
  t.mock.method(PageDriver.prototype, 'close', async () => {});
  const fixes = () => loadMemory(cwd).filter(e => e.kind === 'fix');
  const saved = JSON.stringify({ file: 'pay.yaml', runId: 'run-1' });
  fs.writeFileSync(failure, saved);
  await runSpec(spec, { cwd });
  for (let i = 0; i < 11; i++) addMemory('note', 'Note ' + i, cwd);
  await runSpec(spec, { cwd });
  assert.equal(fixes().length, 1);
  forgetMemory(cwd, fixes()[0].id);
  await runSpec(spec, { cwd });
  assert.equal(fixes().length, 0);
  assert.equal(fs.readFileSync(failure, 'utf8'), saved);
  fs.writeFileSync(failure, JSON.stringify({ file: 'pay.yaml', runId: 'run-2' }));
  await runSpec(spec, { cwd });
  assert.equal(fixes().length, 1);
  clearMemory(cwd);
  await runSpec(spec, { cwd });
  assert.equal(fixes().length, 0);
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
