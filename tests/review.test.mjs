import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PageDriver } from '../dist/drivers/page.js';
import { generateTest } from '../dist/core/generate.js';
import { baselineFile, visualKey } from '../dist/core/visual.js';
import { parseSpec } from '../dist/core/spec.js';
import { runSpec } from '../dist/core/runner.js';
import { loadDotEnv } from '../dist/core/env.js';
import { startServer } from '../dist/server/server.js';
import { explore } from '../dist/core/explore.js';
import { editorHtml } from '../dist/server/editor-ui.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'dist', 'cli.js');

function tmpDir(prefix = 'ruvi-review-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runCli(args, cwd, env = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, ...env },
  });
}

function git(cwd, ...args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

test('AI input passes the locate prompt first and the value object second', async () => {
  const driver = new PageDriver('web');
  const calls = [];
  driver.agent = {
    async input(prompt, opt) {
      calls.push([prompt, opt]);
    },
  };
  await driver.aiInput('the coupon field', 'SAVE10');
  assert.deepEqual(calls, [['the coupon field', { value: 'SAVE10' }]]);
});

test('generate refuses to overwrite an existing test file', async () => {
  const cwd = tmpDir();
  fs.mkdirSync(path.join(cwd, 'tests'));
  const out = path.join(cwd, 'tests', 'exists.yaml');
  fs.writeFileSync(out, 'name: Keep me\nplatform: web\nsteps:\n  - wait: 1\n');
  await assert.rejects(
    generateTest({ url: 'https://example.com', brief: 'x', out: 'tests/exists.yaml', cwd }),
    /already exists/i,
  );
  assert.match(fs.readFileSync(out, 'utf8'), /Keep me/);
});

test('visual baselines use a committable folder and a stable key across machines', () => {
  const a = tmpDir();
  const b = tmpDir();
  const fileA = path.join(a, 'tests', 'shop.yaml');
  const fileB = path.join(b, 'tests', 'shop.yaml');
  assert.equal(visualKey(fileA, a), visualKey(fileB, b));
  const base = baselineFile(fileA, 'home', a);
  assert.equal(path.relative(a, base).split(path.sep).join('/').startsWith('visual-baselines/'), true);
  const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.equal(/(^|\n)\s*visual-baselines\/?\s*(\n|$)/.test(ignore), false);
});

test('run --changed reports invalid tests and exits 1', () => {
  const cwd = tmpDir();
  git(cwd, 'init', '-q');
  git(cwd, 'config', 'user.email', 'test@example.com');
  git(cwd, 'config', 'user.name', 'Test');
  fs.mkdirSync(path.join(cwd, 'tests'));
  const good = 'name: Good\nplatform: web\nsteps:\n  - wait: 1\n';
  fs.writeFileSync(path.join(cwd, 'tests', 'good.yaml'), good);
  fs.writeFileSync(path.join(cwd, 'tests', 'bad.yaml'), 'name: Bad\nplatform: web\nsteps:\n  - click: ""\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(cwd, 'tests', 'good.yaml'), good.replace('wait: 1', 'wait: 2'));
  const r = runCli(['run', 'tests', '--changed', '--dry-run'], cwd);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /bad\.yaml/);
});

test('run --dry-run --pr-comment does not call GitHub', () => {
  const cwd = tmpDir();
  fs.mkdirSync(path.join(cwd, 'tests'));
  fs.writeFileSync(path.join(cwd, 'tests', 't.yaml'), 'name: Dry\nplatform: web\nsteps:\n  - wait: 1\n');
  const r = runCli(['run', 'tests/t.yaml', '--dry-run', '--pr-comment', '--pr', '1'], cwd, {
    GITHUB_TOKEN: '',
    GH_TOKEN: '',
    GITHUB_REPOSITORY: '',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /dry run.*Skipped Slack and GitHub updates/i);
});

test('explore --dry-run --open-pr is rejected and does not touch GitHub', () => {
  const cwd = tmpDir();
  const r = runCli(['explore', 'https://example.com', '--brief', 'find bugs', '--dry-run', '--open-pr'], cwd, {
    GITHUB_TOKEN: 'x',
    GITHUB_REPOSITORY: 'a/b',
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /--open-pr cannot be used with --dry-run/);
});

test('explore --dry-run passes only when a case has steps', () => {
  const cwd = tmpDir();
  const r = runCli(['explore', 'https://example.com', '--brief', 'smoke', '--dry-run', '--json'], cwd);
  assert.equal(r.status, 0, r.stderr);
  const res = JSON.parse(r.stdout);
  assert.equal(res.status, 'passed');
  assert.ok(res.cases.length > 0);
  assert.ok(res.cases[0].steps.length > 0);
});

test('browser editor derives the new-test path from the server tests folder', () => {
  assert.match(editorHtml, /fetch\('\/api\/status'\)/);
  assert.match(editorHtml, /testsDir \+ '\/new-test\.yaml'/);
});

test('browser editor inserts palette steps under steps: with matching indentation', () => {
  assert.match(editorHtml, /const stepLine = indent \+ String\(text\)/);
  assert.match(editorHtml, /lines\.splice\(end, 0, stepLine\)/);
});

test('the live builder blocks .txt tests before any click and only says "Added" when the step was inserted', () => {
  assert.match(editorHtml, /function isPlainTextFile\(\)/);
  assert.match(editorHtml, /if \(!liveId \|\| liveBusy\) return;\s*if \(isPlainTextFile\(\)\) \{[\s\S]*?return;\s*\}\s*const action = \$\('live-action'\)/);
  assert.match(editorHtml, /const added = insertStep\(data\.step\);/);
  assert.match(editorHtml, /if \(added\) \{\s*setLiveMsg\('Added '/);
  assert.doesNotMatch(editorHtml, /\n\s*insertStep\(data\.step\);\n\s*if \(data\.snapshot\)/);
  assert.match(editorHtml, /return false;/);
});

test('package.json builds dist before packing and ships it', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.scripts.prepack ?? '', /tsc/);
  assert.ok(pkg.files.includes('dist'));
});

test('a failed run does not redact the spec values used by retries', async (t) => {
  const cwd = tmpDir();
  const spec = parseSpec(
    'name: Secret retry\nplatform: web\nsteps:\n  - fill: { selector: "#pw", value: "SuperSecret123", secret: true }\n  - expectText: nope\n',
    path.join(cwd, 'secret.yaml'),
  );
  const filled = [];
  t.mock.method(PageDriver.prototype, 'init', async () => {});
  t.mock.method(PageDriver.prototype, 'close', async () => {});
  t.mock.method(PageDriver.prototype, 'fill', async (_selector, value) => { filled.push(value); });
  t.mock.method(PageDriver.prototype, 'expectText', async () => { throw new Error('missing'); });
  t.mock.method(PageDriver.prototype, 'screenshot', async () => undefined);
  const first = await runSpec(spec, { cwd });
  assert.equal(first.status, 'failed');
  assert.equal(first.steps[0].step.value, '***');
  assert.equal(spec.steps[0].value, 'SuperSecret123');
  await runSpec(spec, { cwd });
  assert.deepEqual(filled, ['SuperSecret123', 'SuperSecret123']);
});

test('.env loader ignores keys outside the RUVI/model/provider prefixes', () => {
  const cwd = tmpDir();
  fs.writeFileSync(path.join(cwd, '.env'), 'NODE_OPTIONS=--inspect\nRUVI_REVIEW_OK=yes\nMIDSCENE_REVIEW_OK=yes\n');
  delete process.env.NODE_OPTIONS;
  delete process.env.RUVI_REVIEW_OK;
  delete process.env.MIDSCENE_REVIEW_OK;
  loadDotEnv(cwd);
  assert.equal(process.env.NODE_OPTIONS, undefined);
  assert.equal(process.env.RUVI_REVIEW_OK, 'yes');
  delete process.env.RUVI_REVIEW_OK;
  delete process.env.MIDSCENE_REVIEW_OK;
});

test('saving a new editor test cannot overwrite an existing file', async (t) => {
  const cwd = tmpDir();
  const testsDir = path.join(cwd, 'tests');
  fs.mkdirSync(testsDir, { recursive: true });
  const existing = path.join(testsDir, 'new-test.yaml');
  const first = 'name: First\nplatform: web\nsteps:\n  - wait: 1\n';
  fs.writeFileSync(existing, first);
  const server = await startServer({ port: 0, testsDir, cwd, token: 'tok' });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const res = await fetch(`${base}/api/test`, {
    method: 'PUT',
    headers: { 'x-ruvi-token': 'tok', 'content-type': 'application/json' },
    body: JSON.stringify({ file: 'tests/new-test.yaml', yaml: 'name: Second\nplatform: web\nsteps:\n  - wait: 2\n', create: true }),
  });
  assert.equal(res.status, 409);
  assert.equal(fs.readFileSync(existing, 'utf8'), first);
});

test('changed-test selection works from a subfolder and matches test file names', () => {
  const cwd = tmpDir();
  git(cwd, 'init', '-q');
  git(cwd, 'config', 'user.email', 'test@example.com');
  git(cwd, 'config', 'user.name', 'Test');
  fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
  fs.mkdirSync(path.join(cwd, 'sub', 'tests'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'src', 'checkout.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(cwd, 'sub', 'tests', 'checkout.yaml'), 'name: Flow\nplatform: web\nsteps:\n  - wait: 1\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(cwd, 'src', 'checkout.ts'), 'export const a = 2;\n');
  const r = runCli(['affected', '--dir', 'tests', '--json'], path.join(cwd, 'sub'));
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.tests.map((t) => t.file), ['tests/checkout.yaml']);
});

function exploreFixture(t, replies, failClickOn = []) {
  const cwd = tmpDir();
  const settings = { MIDSCENE_MODEL_NAME: 'test-vision', MIDSCENE_MODEL_BASE_URL: 'http://127.0.0.1:1/v1' };
  Object.assign(process.env, settings);
  t.after(() => { for (const k of Object.keys(settings)) delete process.env[k]; });
  let clickNo = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    const reply = replies.shift();
    assert.ok(reply, 'Unexpected model request');
    return Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }] });
  });
  t.mock.method(PageDriver.prototype, 'init', async () => {});
  t.mock.method(PageDriver.prototype, 'close', async () => {});
  t.mock.method(PageDriver.prototype, 'snapshot', async () => ({ url: 'shop.html', title: 'Shop', text: 'Cart', elements: [] }));
  t.mock.method(PageDriver.prototype, 'screenshot', async () => undefined);
  t.mock.method(PageDriver.prototype, 'click', async () => {
    clickNo++;
    if (failClickOn.includes(clickNo)) throw new Error('click failed');
  });
  t.mock.method(PageDriver.prototype, 'expectText', async () => {});
  return { cwd, platform: 'web', target: { url: 'shop.html' }, brief: 'Verify an order' };
}

test('Explore rejects a plan that has a malformed middle step', async (t) => {
  const replies = [{ cases: [{ title: 'Order', steps: [{ click: '#buy' }, { fill: {} }, { expectText: 'Thanks' }] }] }];
  const result = await explore(exploreFixture(t, replies));
  assert.notEqual(result.status, 'passed');
});

test('Explore does not confirm a second-run failure at a different step position', async (t) => {
  const replies = [
    { cases: [{ title: 'Order', steps: [{ click: '#buy' }, { click: '#buy' }, { expectText: 'Thanks' }] }] },
    { isBug: true, title: 'Buy fails', severity: 'high' },
  ];
  const result = await explore(exploreFixture(t, replies, [2, 3]));
  assert.equal(result.bugs.length, 1);
  assert.notEqual(result.bugs[0].confidence, 'confirmed');
  assert.notEqual(result.bugs[0].reproduced, true);
});

test('AI test selection adds to file matches instead of replacing them', async (t) => {
  const cwd = tmpDir();
  git(cwd, 'init', '-q');
  git(cwd, 'config', 'user.email', 'test@example.com');
  git(cwd, 'config', 'user.name', 'Test');
  fs.mkdirSync(path.join(cwd, 'tests'));
  const body = (n) => `name: Test ${n}\nplatform: web\nsteps:\n  - wait: ${n}\n`;
  fs.writeFileSync(path.join(cwd, 'tests', 'one.yaml'), body(1));
  fs.writeFileSync(path.join(cwd, 'tests', 'two.yaml'), body(2));
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(cwd, 'tests', 'one.yaml'), body(3));
  fs.writeFileSync(path.join(cwd, 'tests', 'two.yaml'), body(4));
  const settings = { MIDSCENE_MODEL_NAME: 'test-vision', MIDSCENE_MODEL_BASE_URL: 'http://127.0.0.1:1/v1' };
  Object.assign(process.env, settings);
  t.after(() => { for (const k of Object.keys(settings)) delete process.env[k]; });
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [{ message: { content: JSON.stringify({ selected: [{ file: 'tests/one.yaml', reason: 'touches one' }] }) } }] }),
  );
  const { affectedTestsWithAi } = await import('../dist/core/ai-select.js');
  const picked = await affectedTestsWithAi('HEAD', path.join(cwd, 'tests'), cwd);
  assert.deepEqual(picked.tests.map((x) => x.file).sort(), ['tests/one.yaml', 'tests/two.yaml']);
  assert.match(picked.tests.find((x) => x.file === 'tests/one.yaml').reasons.join(' '), /AI \(test-vision\)/);
});
