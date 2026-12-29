import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { dataFile, flattenData, generateFakeData, loadDataVars, writeData } from '../dist/core/data.js';
import { expandSpecCases, loadSpec, parseSpec } from '../dist/core/spec.js';
import { runSpec } from '../dist/core/runner.js';

const CLI = path.resolve('dist/cli.js');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-data-'));
}

test('fake data is deterministic for a seed and flat vars have the expected shape', t => {
  const clock = t.mock.method(Date, 'now', () => 1710000000000);
  const a = generateFakeData({ users: 2, products: 2, orders: 2, seed: 42, currency: 'eur' });
  clock.mock.mockImplementation(() => 1810000000000);
  const b = generateFakeData({ users: 2, products: 2, orders: 2, seed: 42, currency: 'eur' });
  assert.deepEqual(flattenData(a), flattenData(b));
  assert.equal(a.users.length, 2);
  assert.equal(a.products.length, 2);
  assert.equal(a.orders.length, 2);
  assert.match(a.users[0].email, /@example\.test$/);
  assert.equal(a.products[0].currency, 'EUR');
  const vars = flattenData(a);
  assert.equal(vars['user1.email'], a.users[0].email);
  assert.equal(vars['product2.sku'], a.products[1].sku);
  assert.equal(vars['order1.id'], a.orders[0].id);
  assert.equal(vars['order1.total'], String(a.orders[0].total));
  assert.equal(vars['data.users'], '2');
  // A different seed gives different values.
  const c = generateFakeData({ users: 1, products: 1, orders: 1, seed: 43 });
  assert.notEqual(c.users[0].email, generateFakeData({ users: 1, products: 1, orders: 1, seed: 44 }).users[0].email);
});

test('ruvi data writes .ruvi/data.json and loadSpec fills {{vars}} from it', () => {
  const cwd = tmpDir();
  fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true });
  const res = spawnSync(process.execPath, [CLI, 'data', '--users', '2', '--seed', '7', '--currency', 'EUR'], {
    cwd,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Wrote fake data/);
  assert.match(res.stdout, /\{\{user1\.email\}\}/);
  const file = dataFile(cwd);
  assert.equal(fs.existsSync(file), true);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.users.length, 2);
  assert.equal(saved.seed, 7);

  const testFile = path.join(cwd, 'tests', 'signup.yaml');
  fs.writeFileSync(
    testFile,
    [
      'platform: web',
      'name: Signup',
      'vars:',
      '  tenant: acme',
      'steps:',
      '  - fill: { selector: "#email", value: "{{user1.email}}" }',
      '  - fill: { selector: "#tenant", value: "{{tenant}}" }',
    ].join('\n'),
  );
  const prev = process.cwd();
  try {
    process.chdir(cwd);
    const spec = loadSpec(testFile);
    assert.equal(spec.steps[0].kind, 'fill');
    assert.equal(spec.steps[0].value, saved.vars['user1.email']);
    // Test vars win over data vars.
    assert.equal(spec.steps[1].value, 'acme');
    // Files parsed without loadSpec still leave the template text.
    const raw = parseSpec(fs.readFileSync(testFile, 'utf8'), testFile);
    assert.equal(raw.steps[0].value, '{{user1.email}}');
  } finally {
    process.chdir(prev);
  }
});

test('a broken .ruvi/data.json is ignored and data files use flat string vars only', () => {
  const cwd = tmpDir();
  fs.mkdirSync(path.join(cwd, '.ruvi'), { recursive: true });
  fs.writeFileSync(dataFile(cwd), '{not json');
  assert.deepEqual(loadDataVars(cwd), {});
  fs.writeFileSync(dataFile(cwd), JSON.stringify({ vars: { a: 'x', n: 2, obj: { no: true } } }));
  assert.deepEqual(loadDataVars(cwd), { a: 'x', n: '2' });
  const out = path.join(cwd, 'custom', 'data.json');
  const saved = writeData(out, generateFakeData({ users: 1, products: 0, orders: 0, seed: 1 }));
  assert.equal(saved.vars['user1.name'], saved.users[0].name);
  assert.equal(fs.existsSync(out), true);
});

test('ruvi data validates its options', () => {
  const cwd = tmpDir();
  const bad = (args) => spawnSync(process.execPath, [CLI, 'data', ...args], { cwd, encoding: 'utf8' });
  assert.match(bad(['--users', '-1']).stderr, /needs a value|whole number/);
  assert.match(bad(['--users', '2.5']).stderr, /whole number/);
  assert.match(bad(['--sead', '7']).stderr, /Unexpected argument/);
  assert.equal(fs.existsSync(dataFile(cwd)), false);
  assert.match(bad(['--seed', 'x']).stderr, /--seed/);
  assert.match(bad(['--currency', 'eu']).stderr, /3-letter code/);
  assert.match(bad(['--users', '0', '--products', '0', '--orders', '0']).stderr, /at least one/);
  const json = bad(['--users', '1', '--products', '0', '--orders', '0', '--seed', '5', '--json']);
  assert.equal(json.status, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout).users.length, 1);
});

test('custom data exports explain the load path and preserve the active defaults', () => {
  const cwd = tmpDir();
  const active = writeData(dataFile(cwd), generateFakeData({ seed: 4 }));
  const run = (...args) => spawnSync(process.execPath, [CLI, 'data', '--seed', '7', ...args], { cwd, encoding: 'utf8' });
  const exported = run('--out', 'fixtures/example.json');
  assert.equal(exported.status, 0, exported.stderr);
  assert.match(exported.stdout, /Custom export only.*\.ruvi\/data\.json/);
  assert.doesNotMatch(exported.stdout, /\{\{user1\.email\}\}/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(cwd, 'fixtures/example.json'), 'utf8')).seed, 7);
  assert.deepEqual(loadDataVars(cwd), active.vars);
  assert.equal(JSON.parse(run('--out', 'other.json', '--json').stdout).seed, 7);
  assert.match(run('--out', './.ruvi/data.json').stdout, /load these variables automatically/);
  assert.equal(loadDataVars(cwd)['data.seed'], '7');
});

test('generated passwords passed as secret module arguments stay hidden in every case and report', async () => {
  const cwd = tmpDir();
  const saved = writeData(dataFile(cwd), generateFakeData({ seed: 4 }));
  fs.mkdirSync(path.join(cwd, 'tests'));
  fs.mkdirSync(path.join(cwd, 'modules'));
  const file = path.join(cwd, 'tests', 'signup.yaml');
  fs.writeFileSync(path.join(cwd, 'modules', 'login.yaml'), 'steps:\n  - use: credentials\n');
  fs.writeFileSync(path.join(cwd, 'modules', 'credentials.yaml'),
    'steps:\n  - fill: { selector: "#password", value: "{{password}}" }\n');
  for (const cases of [[], ['cases:', '  - caseName: default', '  - caseName: custom', '    user1.password: fake-override']]) {
    fs.writeFileSync(file, [
      'platform: web', ...cases, 'steps:', '  - use:', '      module: login', '      vars:',
      '        password: { value: "{{user1.password}}", secret: true }',
    ].join('\n'));
    const rows = expandSpecCases(loadSpec(file, undefined, cwd));
    assert.equal(rows.length, cases.length ? 2 : 1);
    for (const row of rows) {
      const value = row.caseLabel === 'custom' ? 'fake-override' : saved.vars['user1.password'];
      assert.equal(row.steps[0].value, value);
      assert.ok(row.secrets.includes(value));
      const result = await runSpec(row, { cwd, dryRun: true });
      assert.equal(result.status, 'passed');
      assert.equal(result.steps[0].step.value, '***');
      for (const report of ['result.json', 'report.md', 'report.html']) {
        assert.ok(!fs.readFileSync(path.join(cwd, 'runs', result.id, report), 'utf8').includes(value), report);
      }
    }
  }
});

test('project data respects case overrides, modules and the caller project root', () => {
  const cwd = tmpDir();
  const saved = writeData(dataFile(cwd), generateFakeData({ seed: 4 }));
  const file = path.join(cwd, 'example.yaml');
  const load = () => loadSpec(file, undefined, cwd);
  fs.writeFileSync(file, 'platform: web\nsteps:\n  - wait: 1\n');
  assert.equal(load().vars, undefined);
  fs.mkdirSync(path.join(cwd, 'modules'));
  fs.writeFileSync(path.join(cwd, 'modules', 'show.yaml'), 'steps:\n  - expectText: "{{user1.email}}"\n');
  fs.writeFileSync(file, [
    'platform: web', 'cases:', '  - caseName: generated',
    '  - caseName: custom', '    user1.email: local',
    'before:', '  - expectText: "{{product1.name}}"', 'steps:', '  - use: show',
  ].join('\n'));
  const [a, b] = expandSpecCases(load());
  assert.equal(a.steps[0].text, saved.vars['user1.email']);
  assert.equal(a.before[0].text, saved.vars['product1.name']);
  assert.equal(b.steps[0].text, 'local');
  assert.equal(a.vars['order1.id'], undefined);
});
