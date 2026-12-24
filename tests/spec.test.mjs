import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findTestFiles, loadSpec, parseSpec } from '../dist/core/spec.js';
import { initProject } from '../dist/core/init.js';
import { resolveTargetUrl } from '../dist/drivers/util.js';
import { pathToFileURL } from 'node:url';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-spec-'));
}

test('fill/select/input accept secret: true', () => {
  const text = `
platform: web
steps:
  - fill: { selector: "#email", value: "buyer@example.com", secret: true }
  - select: { selector: "#country", value: "DE", secret: true }
  - input: { prompt: "the coupon field", value: "SAVE10", secret: true }
`;
  const spec = parseSpec(text, 't.yaml');
  assert.equal(spec.steps[0].secret, true);
  assert.equal(spec.steps[1].secret, true);
  assert.equal(spec.steps[2].secret, true);
});

test('expect steps do not accept secret', () => {
  const text = `
platform: web
steps:
  - expectVisible: "#email"
`;
  const spec = parseSpec(text, 't.yaml');
  assert.equal('secret' in spec.steps[0], false);
});

test('{{env.NAME}} reads values from the environment', () => {
  process.env.RUVI_TEST_EMAIL = 'env@example.com';
  const text = `
platform: web
steps:
  - fill: { selector: "#email", value: "{{env.RUVI_TEST_EMAIL}}", secret: true }
`;
  const spec = parseSpec(text, 't.yaml');
  assert.equal(spec.steps[0].value, 'env@example.com');
  delete process.env.RUVI_TEST_EMAIL;
});

test('missing {{env.NAME}} stays visible as a placeholder', () => {
  const text = `
platform: web
steps:
  - fill: { selector: "#email", value: "{{env.RUVI_TEST_MISSING_XYZ}}" }
`;
  const spec = parseSpec(text, 't.yaml');
  assert.equal(spec.steps[0].value, '{{env.RUVI_TEST_MISSING_XYZ}}');
});

test('plain-English .txt test turns lines into web act and assert steps', () => {
  const text = `
# simple shop flow
Open ../demo-app/index.html
Search for "monitor" and add it to the cart.
Check that the cart shows 1 item.
Click Checkout.
Verify the total is $199.
`;
  const spec = parseSpec(text, 'shop-flow.txt');
  assert.equal(spec.name, 'Shop flow');
  assert.equal(spec.platform, 'web');
  assert.equal(spec.target.url, '../demo-app/index.html');
  assert.deepEqual(
    spec.steps.map((s) => [s.kind, s.kind === 'assert' || s.kind === 'act' ? s.prompt : '']),
    [
      ['act', 'Search for "monitor" and add it to the cart.'],
      ['assert', 'Check that the cart shows 1 item.'],
      ['act', 'Click Checkout.'],
      ['assert', 'Verify the total is $199.'],
    ],
  );
});

test('plain-English .txt test needs a start page and at least one step', () => {
  assert.throws(() => parseSpec('Verify the receipt.\nOpen shop.html', 'late.txt'), /start with/i);
  assert.throws(() => parseSpec('Click Checkout.\n', 'shop.txt'), /start with a line like "Open/i);
  assert.throws(() => parseSpec('Open ../demo-app/index.html\n', 'shop.txt'), /at least one plain-English step/i);
});

test('plain-English input rejects structured steps before dispatch, including list and flow forms', () => {
  for (const line of [
    '1. expectVisible: "#cart"', '* expectText: Receipt', '• "expectNotText": Error',
    'steps:\n  - { expectText: Receipt }', '- {expectText: Receipt}', '[{click: "#buy"}]',
  ]) {
    assert.throws(() => parseSpec('# Shop\n\nOpen shop.html\n' + line, 'shop.txt'), /line 4 looks like YAML/);
  }
  const spec = parseSpec('1. Open shop.html\n2. assert: Total is $5.00\n3. Click Checkout.', 'shop.txt');
  assert.deepEqual(spec.steps.map(step => step.kind), ['assert', 'act']);
});

test('upload fixtures do not affect discovery or suppress starter creation', t => {
  const cwd = tmpDir();
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const dir = path.join(cwd, 'tests');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'balance.txt'), 'Open balance: $32.00');
  fs.writeFileSync(path.join(dir, 'hours.txt'), 'Open daily from 9 AM.');
  assert.deepEqual(findTestFiles(dir), []);
  assert.ok(initProject(cwd).created.includes('tests/example.yaml'));
  assert.deepEqual(findTestFiles(dir), [path.join(dir, 'example.yaml')]);
  assert.ok(initProject(cwd).skipped.includes('tests/ (already has tests)'));
});

test('local URLs keep page parameters and anchors separate from the filename', () => {
  const base = path.resolve('test pages');
  assert.equal(resolveTargetUrl('shop.html?q=cart#total', base),
    pathToFileURL(path.join(base, 'shop.html')).href + '?q=cart#total');
});

test('plain-English .txt checks accept common wording and reject YAML lines', () => {
  const text = [
    'Open ../demo-app/index.html',
    '- Check that the cart shows 1 item.',
    'Ensure the total is $199.',
    'Confirm the order is visible.',
    'The page should show "Thank you".',
    'assert: The badge shows 1',
    'Click Finish.',
  ].join('\n');
  const spec = parseSpec(text, 'shop.txt');
  assert.deepEqual(spec.steps.map((s) => s.kind), ['assert', 'assert', 'assert', 'assert', 'assert', 'act']);
  assert.equal(spec.steps[5].prompt, 'Click Finish.');
  assert.throws(() => parseSpec('Open shop.html\n- expectText: "Welcome"\n', 'shop.txt'), /looks like YAML/i);
  assert.throws(() => parseSpec('Open shop.html\nsteps:\n  - click: "#buy"\n', 'shop.txt'), /looks like YAML/i);
});

test('plain-English "should" checks with decimal prices stay checks', () => {
  const text = [
    'Open shop.html',
    'The total of $5 should be visible.',
    'The total of $5.00 should be visible.',
    'The item at $5.00 should appear in the cart.',
  ].join('\n');
  const spec = parseSpec(text, 'shop.txt');
  assert.deepEqual(spec.steps.map((s) => s.kind), ['assert', 'assert', 'assert']);
});

test('test discovery ignores ordinary .txt fixtures but finds plain-English tests', () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'fixtures'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'fixtures', 'notes.txt'), 'Upload fixture\nhello world\n');
  fs.writeFileSync(path.join(dir, 'checkout.txt'), 'Open ../demo-app/index.html\nCheck the cart shows 1 item.\n');
  fs.writeFileSync(path.join(dir, 'smoke.yaml'), 'platform: web\nsteps:\n  - wait: 1\n');
  assert.deepEqual(findTestFiles(dir).map((f) => path.basename(f)), ['checkout.txt', 'smoke.yaml']);
});

test('loadSpec reads plain-English .txt tests', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'shop-flow.txt');
  fs.writeFileSync(file, 'Open ../demo-app/index.html\nClick Checkout.\n');
  const spec = loadSpec(file);
  assert.equal(spec.steps.length, 1);
  assert.equal(spec.steps[0].kind, 'act');
  assert.equal(spec.target.url, '../demo-app/index.html');
});

test('loadSpec expands module secret vars into spec.secrets', () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'modules'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'modules', 'login.yaml'),
    `name: Login
vars:
  password: { value: "ModSecret999", secret: true }
steps:
  - fill: { selector: "#password", value: "{{password}}" }
`,
  );
  fs.writeFileSync(
    path.join(dir, 'test.yaml'),
    `name: Module secret test
platform: web
steps:
  - use: login
  - expectVisible: "#home"
`,
  );
  const spec = loadSpec(path.join(dir, 'test.yaml'));
  assert.equal(spec.steps[0].value, 'ModSecret999');
  assert.deepEqual(spec.secrets, ['ModSecret999']);
});
