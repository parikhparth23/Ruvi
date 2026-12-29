import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRegression, reproduceBug, verifyLastFailure } from '../dist/core/regression.js';
import { runTestFile } from '../dist/core/runner.js';
import { PageDriver } from '../dist/drivers/page.js';
import { startServer } from '../dist/server/server.js';

function checkout(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-payment-'));
  const saved = process.env.RUVI_PROFILE;
  delete process.env.RUVI_PROFILE;
  t.after(() => {
    if (saved === undefined) delete process.env.RUVI_PROFILE;
    else process.env.RUVI_PROFILE = saved;
    fs.rmSync(cwd, { recursive: true, force: true });
  });
  function write(name, value) {
    const file = path.join(cwd, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value));
    return file;
  }
  const read = name => JSON.parse(fs.readFileSync(path.join(cwd, name), 'utf8'));
  const pages = new Map([['shop', 'Declined'], ['staging', 'Declined']]);
  const failed = {
    title: 'expect no text "Declined"', step: { kind: 'expectNotText', text: 'Declined' },
    status: 'failed', error: 'Unexpected text: Declined', ms: 1,
  };
  const explore = (steps = [failed]) => write('explores/payment/result.json', {
    id: 'payment', platform: 'web', target: { url: 'shop' }, status: 'failed', dryRun: false,
    cases: [{ title: 'Buy', bugId: 'BUG-1', steps, status: 'failed' }],
    bugs: [{ id: 'BUG-1', title: 'Declined payment', caseTitle: 'Buy', confidence: 'confirmed' }],
  });
  explore();
  write('.ruvi/config.yaml', { profiles: {
    original: { target: { url: 'shop' } },
    staging: { target: { url: 'staging', viewport: { width: 375, height: 812 } } },
  } });
  for (const method of ['close', 'screenshot', 'pageState']) t.mock.method(PageDriver.prototype, method, async () => {});
  t.mock.method(PageDriver.prototype, 'init', async function (target) { this.shop = path.basename(target.url); });
  t.mock.method(PageDriver.prototype, 'expectNotText', async function (value) {
    if (pages.get(this.shop) === value) throw Error('Unexpected text: ' + value);
  });
  return { cwd, write, read, pages, explore, failed };
}

test('retrying staging preserves the failed checkout and both run IDs through promotion', async t => {
  const { cwd, read, pages } = checkout(t);
  const original = await reproduceBug(cwd, 'BUG-1', { profile: 'original' });
  assert.equal(original.reproduced, true);
  const existing = await createRegression(cwd, 'BUG-1', { run: false });
  const other = await verifyLastFailure(cwd, { profile: 'staging' });
  assert.equal(other.run.status, 'failed');
  assert.equal(read('.ruvi/last-failure.json').runId, original.run.id);
  pages.set('staging', 'Receipt');
  const retry = await verifyLastFailure(cwd);
  assert.equal(retry.run.profile, 'original');
  assert.equal(retry.passed, false);
  pages.set('shop', 'Receipt');
  const fixed = await verifyLastFailure(cwd);
  assert.equal(fixed.passed, true, fixed.summary);
  assert.equal(fixed.regression, existing.file);
  const record = read('.ruvi/regressions/BUG-1.json');
  assert.equal(record.reproduction.runId, original.run.id);
  assert.equal(record.reproduction.at, original.run.endedAt);
  assert.equal(record.verifiedRunId, fixed.run.id);

  // Verify the promoted file again using its own path and the original deployment.
  pages.set('shop', 'Declined');
  const testFile = path.resolve(cwd, existing.file);
  await runTestFile(testFile, { cwd, profile: 'original' });
  pages.set('shop', 'Receipt');
  const recheck = await verifyLastFailure(cwd);
  assert.equal(recheck.passed, true, recheck.summary);
});

test('ruvi data leaves an unrelated saved bug eligible for verification', async t => {
  const { cwd, read, pages } = checkout(t);
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  const previous = process.cwd();
  process.chdir(cwd);
  try {
    const original = await reproduceBug(cwd, 'BUG-1', { profile: 'original' });
    assert.equal(original.reproduced, true);
    const data = spawnSync(process.execPath, [cli, 'data', '--seed', '42'], { cwd, encoding: 'utf8', timeout: 15000 });
    assert.equal(data.status, 0, data.stderr);
    assert.ok(read('.ruvi/data.json').vars['user1.email']);
    pages.set('shop', 'Receipt');
    const fixed = await verifyLastFailure(cwd);
    assert.equal(fixed.run.specHash, original.run.specHash);
    assert.equal(fixed.passed, true, fixed.summary);
    assert.equal(read('.ruvi/regressions/BUG-1.json').reproduction.runId, original.run.id);
  } finally {
    process.chdir(previous);
  }
});

test('a new failure with the same profile name but a different target cannot replace the original proof', async t => {
  const { cwd, write, read, pages } = checkout(t);
  const created = await createRegression(cwd, 'BUG-1', { profile: 'original' });
  assert.equal(created.reproduced, true);
  write('.ruvi/config.yaml', { profiles: { original: { target: { url: 'staging' } } } });
  const { runs } = await runTestFile(path.resolve(cwd, created.file), { cwd, profile: 'original' });
  assert.equal(runs[0].status, 'failed');
  pages.set('staging', 'Receipt');
  const result = await verifyLastFailure(cwd);
  assert.equal(result.run.status, 'passed');
  assert.equal(result.passed, false);
  assert.match(result.summary, /NOT VERIFIED/);
  assert.equal(read('.ruvi/regressions/BUG-1.json').verified, false);
});

test('dashboard and MCP use the selected profile for every case', async t => {
  const { cwd, write, read } = checkout(t);
  process.env.RUVI_PROFILE = 'staging';
  const file = 'tests/payment.yaml';
  write(file, {
    platform: 'web', target: { url: 'shop' },
    cases: [{ error: 'Expired' }, { error: 'Declined' }],
    steps: [{ expectNotText: '{{error}}' }],
  });
  const server = await startServer({ port: 0, testsDir: path.join(cwd, 'tests'), cwd });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/run', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-ruvi-token': server.token },
    body: JSON.stringify({ file, dryRun: true }),
  });
  assert.equal(response.status, 200);
  const dashboard = await response.json();
  assert.deepEqual(dashboard.runs.map(r => [r.profile, r.viewport.width]), [['staging', 375], ['staging', 375]]);
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'ruvi_run_test', arguments: { file, dry_run: true } } });
  const mcp = spawnSync(process.execPath, [cli, 'mcp'], { cwd, input: input + '\n', encoding: 'utf8', timeout: 15000 });
  assert.equal(mcp.status, 0, mcp.stderr);
  const summary = JSON.parse(mcp.stdout).result.content[0].text;
  assert.equal(summary.match(/Profile: staging/g)?.length, 2, summary);
  const reports = fs.readdirSync(path.join(cwd, 'runs')).map(id => read('runs/' + id + '/result.json'));
  assert.equal(reports.length, 4);
  assert.ok(reports.every(r => r.profile === 'staging' && r.viewport.width === 375));
});

test('promoting a separate staging reproduction preserves the original checkout failure', async t => {
  const { cwd, read, pages } = checkout(t);
  const original = await createRegression(cwd, 'BUG-1', { profile: 'original' });
  const before = read('.ruvi/regressions/BUG-1.json');
  const staged = await reproduceBug(cwd, 'BUG-1', { profile: 'staging' });
  assert.ok(original.reproduced && staged.reproduced);
  pages.set('staging', 'Receipt');
  const checked = await verifyLastFailure(cwd);
  assert.equal(checked.run.status, 'passed');
  assert.equal(checked.passed, false);
  assert.match(checked.summary, /NOT VERIFIED/);
  assert.deepEqual(read('.ruvi/regressions/BUG-1.json'), before);

  // A separate reproduction on the same target can verify the existing regression.
  await reproduceBug(cwd, 'BUG-1', { profile: 'original' });
  pages.set('shop', 'Receipt');
  const fixed = await verifyLastFailure(cwd);
  assert.equal(fixed.passed, true, fixed.summary);
  assert.equal(fixed.regression, original.file);
  const after = read('.ruvi/regressions/BUG-1.json');
  assert.equal(after.reproduction.runId, original.run.id);
  assert.equal(after.verifiedRunId, fixed.run.id);
});

test('cached creation checks effective settings without running or rewriting the test', async t => {
  const { cwd, read, write, pages } = checkout(t);
  const again = opts => createRegression(cwd, 'BUG-1', { profile: 'original', ...opts });
  const original = await again();
  assert.equal((await again()).reproduced, true);
  pages.set('staging', 'Receipt');
  for (const opts of [{ profile: 'staging' }, { browser: 'firefox' }, { viewport: { width: 320, height: 480 } }]) {
    const cached = await again(opts);
    assert.equal(cached.created, false);
    assert.equal(cached.run, undefined);
    assert.equal(cached.reproduced, false);
    assert.match(cached.reproductionReason, /settings/);
  }
  await assert.rejects(again({ profile: 'missing' }), /not found/);
  write('.ruvi/config.yaml', { profiles: { original: { target: { url: 'staging' } } } });
  assert.equal((await again()).reproduced, false);
  assert.equal(read('.ruvi/regressions/BUG-1.json').reproduction.runId, original.run.id);
});

test('verify detects edited locale settings while preserving explicit overrides', async t => {
  const { cwd, write, pages } = checkout(t);
  const save = (locale, timezone) => write('tests/locale.yaml', {
    name: 'Payment', platform: 'web', target: { url: 'shop' }, locale, timezone,
    steps: [{ expectNotText: 'Declined' }],
  });
  const file = save('de-DE', 'Europe/Berlin');
  await runTestFile(file, { cwd });
  save('fr-FR', 'Europe/Paris');
  pages.set('shop', 'Receipt');
  const changed = await verifyLastFailure(cwd);
  assert.equal(changed.run.locale, 'fr-FR');
  assert.equal(changed.passed, false);
  pages.set('shop', 'Declined');
  await runTestFile(file, { cwd, locale: 'ja-JP', timezone: 'Asia/Tokyo' });
  pages.set('shop', 'Receipt');
  const same = await verifyLastFailure(cwd);
  assert.equal(same.run.locale, 'ja-JP');
  assert.equal(same.run.timezone, 'Asia/Tokyo');
  assert.equal(same.passed, true);
});
