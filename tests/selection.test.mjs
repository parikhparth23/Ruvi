import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const smoke = 'platform: web\nsteps:\n  - wait: 1\n';
const invalid = 'platform: android\nsteps:\n  - typo: 1\n';

function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-selection-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH, HOME: root, USERPROFILE: root, TMPDIR: root, TMP: root, TEMP: root,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(root, 'empty-config'),
  };
  for (const key of ['SystemRoot', 'WINDIR', 'PATHEXT', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  function call(cmd, args, cwd = root) {
    const result = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: 20000 });
    assert.ifError(result.error);
    return result;
  }
  function git(...args) {
    const result = call('git', args);
    assert.equal(result.status, 0, result.stderr);
  }
  function commit() {
    git('add', '.');
    git('-c', 'user.email=fixture@example.invalid', '-c', 'user.name=Fixture',
      'commit', '-qm', 'Base', '--allow-empty');
  }
  function write(file, text) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
    return target;
  }
  const run = (...args) => call(process.execPath, [cli, ...args]);
  const shard = id => run('run', 'tests', '--changed', '--dry-run', '--json', '--shard', id);
  git('init', '--template=', '-q');
  return { root, env, call, git, commit, write, run, shard };
}

function files(result) {
  assert.equal(result.status, 0, result.stderr);
  return [JSON.parse(result.stdout)].flat().map(row => row.file.replaceAll('\\', '/').normalize('NFC'));
}

test('affected respects the working directory for tracked, untracked and Unicode paths', t => {
  const { root, write, commit, call } = project(t);
  write('qa/tests/local/注文.yaml', smoke);
  write('qa/tests/shop/checkout.yaml', smoke);
  commit();
  write('qa/tests/local/注文.yaml', smoke + '  - wait: 2\n');
  write('src/checkout.ts', 'export const amount = 1;\n');
  const result = call(process.execPath, [cli, 'affected', '--json'], path.join(root, 'qa'));
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.deepEqual(output.changedFiles.sort(), ['../src/checkout.ts', 'tests/local/注文.yaml']);
  assert.deepEqual(output.tests.map(row => row.file).sort(), ['tests/local/注文.yaml', 'tests/shop/checkout.yaml']);
});

test('changing a nested module selects its callers without a filename match', t => {
  const { write, commit, shard } = project(t);
  write('tests/checkout.yaml', 'platform: web\nsteps:\n  - use: purchase\n');
  write('tests/catalog.yaml', smoke);
  write('modules/purchase.yaml', 'steps:\n  - use: login\n');
  write('modules/login.yaml', 'steps:\n  - wait: 1\n');
  commit();
  write('modules/login.yaml', 'steps:\n  - wait: 2\n');
  assert.deepEqual(files(shard('1/1')), ['tests/checkout.yaml']);
});

test('changed selection honors explicit files, multiple directories and duplicate inputs', t => {
  const { write, commit, run } = project(t);
  commit();
  write('tests/unwanted.yaml', smoke);
  write('a/one.yaml', smoke);
  write('a/another.yaml', smoke);
  write('b/two.yaml', smoke);
  const result = run('run', 'a/one.yaml', 'b', './b/two.yaml', '--changed', '--dry-run', '--json');
  assert.deepEqual(files(result).sort(), ['a/one.yaml', 'b/two.yaml']);
});

test('valid and invalid files share one manifest, including their exit status and declared platform', t => {
  const { write, commit, shard, run } = project(t);
  commit();
  write('tests/a.yaml', smoke);
  write('tests/b.yaml', invalid);
  const affected = run('affected', '--json');
  assert.equal(affected.status, 1);
  assert.equal(JSON.parse(affected.stdout).skipped[0].file, 'tests/b.yaml');
  assert.deepEqual(files(shard('1/2')), ['tests/a.yaml']);
  const second = shard('2/2');
  assert.equal(second.status, 1);
  const failed = JSON.parse(second.stdout);
  assert.equal(failed.platform, 'android');
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /typo/);
});

test('locale and worker-specific validation do not shift tests into another shard', t => {
  const { write, commit, shard, env } = project(t);
  commit();
  write('tests/a.txt', 'Open {{env.RUVI_PAGE}}\nVerify the logo is visible.\n');
  write('tests/z.yaml', smoke);
  write('tests/ä.yaml', smoke);
  env.LANG = 'en_US.UTF-8';
  env.RUVI_PAGE = 'shop.html';
  const one = files(shard('1/2'));
  env.LANG = 'sv_SE.UTF-8';
  delete env.RUVI_PAGE;
  const two = files(shard('2/2'));
  assert.deepEqual([...one, ...two].sort(), ['tests/a.txt', 'tests/z.yaml', 'tests/ä.yaml']);
});

test('device report paths stay out of JSON and JUnit on stdout', t => {
  const { write, call } = project(t);
  write('tests/shop.yaml', 'platform: ios\nsteps:\n  - wait: 1\n');
  const driver = new URL('../dist/drivers/device.js', import.meta.url).href;
  const mock = write('mock.mjs', [
    `import { DeviceDriver } from ${JSON.stringify(driver)};`,
    'DeviceDriver.prototype.init = async function () {',
    "  if (process.env.MIDSCENE_REPORT_QUIET !== 'true') console.log('Midscene - report file updated: report.html');",
    '};',
  ].join('\n'));
  const run = (...args) => call(process.execPath, ['--import', pathToFileURL(mock).href, cli, 'run', 'tests', ...args]);
  const json = run('--json');
  assert.equal(json.status, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout).status, 'passed');
  const junit = run('--junit', '-');
  assert.equal(junit.status, 0, junit.stderr);
  assert.match(junit.stdout, /^<\?xml[\s\S]*<\/testsuites>\s*$/);
  assert.match(run().stdout, /Midscene - report file updated/);
});

test('dry-run selection is offline and writes only JUnit XML to stdout', t => {
  const { write, root, commit, env, call } = project(t);
  const mock = write('mock.mjs', [
    "import fs from 'node:fs';",
    "globalThis.fetch = async () => { fs.writeFileSync('called', '1'); throw Error('Offline'); };",
  ].join('\n'));
  commit();
  write('tests/shop.yaml', smoke);
  env.MIDSCENE_MODEL_NAME = 'fixture';
  env.MIDSCENE_MODEL_BASE_URL = 'http://127.0.0.1/v1';
  const result = call(process.execPath, [
    '--import', pathToFileURL(mock).href, cli, 'run', 'tests',
    '--changed', '--ai', '--dry-run', '--cache', '--junit', '-',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(root, 'called')), false);
  assert.match(result.stdout, /^<\?xml[\s\S]*<\/testsuites>\s*$/);
  assert.match(result.stdout, /<testsuite name="shop"/);
});

test('an otherwise unrelated dynamic target cannot displace an affected test on another worker', t => {
  const { write, commit, run, shard, env } = project(t);
  write('tests/a.txt', 'Open {{env.RUVI_PAGE}}\nVerify the logo is visible.\n');
  write('tests/catalog.yaml', smoke);
  write('tests/shipping.yaml', smoke);
  write('tests/unrelated.yaml', smoke);
  commit();
  write('src/catalog.ts', 'export const items = 1;\n');
  write('src/shipping.ts', 'export const price = 3;\n');
  env.RUVI_PAGE = 'shop.html';
  const direct = run('run', 'tests', '--changed', '--dry-run', '--json');
  assert.deepEqual(files(direct).sort(), ['tests/catalog.yaml', 'tests/shipping.yaml']);
  const one = files(shard('1/2'));
  delete env.RUVI_PAGE;
  const two = files(shard('2/2'));
  assert.deepEqual([...one, ...two].sort(), ['tests/a.txt', 'tests/catalog.yaml', 'tests/shipping.yaml']);
});

test('empty changed selections keep the failed status and write parseable JSON and XML', t => {
  const { root, write, commit, run } = project(t);
  write('tests/smoke.yaml', smoke);
  commit();
  const result = run('run', 'tests', '--changed', '--dry-run', '--json', '--junit', 'out.xml');
  assert.equal(result.status, 1);
  assert.deepEqual(JSON.parse(result.stdout), []);
  assert.match(fs.readFileSync(path.join(root, 'out.xml'), 'utf8'), /<testsuites>\s*<\/testsuites>/);
});
