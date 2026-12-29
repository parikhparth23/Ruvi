import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { A11Y_RULES, normalizeA11yOptions, normalizeA11yRules, selectA11yRules } from '../dist/core/a11y.js';

const CLI = path.resolve('dist/cli.js');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-a11y-'));
}

const GOOD = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Good page</title></head>
<body style="background:#fff;color:#111"><main><h1>Shop</h1><h2>Cart</h2><p>Hello there</p><button style="min-height:32px">Pay</button></main></body></html>`;

const BAD = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Bad page</title></head>
<body style="background:#fff;color:#111">
<h1>Shop</h1>
<h3>Cart</h3>
<p style="background:#fff;color:#bbbbbb">Too faint to read</p>
<div aria-hidden="true"><button style="min-height:32px">Hidden but focusable</button></div>
</body></html>`;

const BAD2 = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>More problems</title>
<meta name="viewport" content="width=device-width, user-scalable=no">
</head>
<body style="background:#fff;color:#111"><main>
<h1>Shop</h1>
<h2></h2>
<a href="#a" aria-labelledby="missing-id" style="min-height:30px">Go</a>
<div role="list"><div role="tab">No list items</div></div>
<ul><div>Not a list item</div></ul>
<a href="/one" style="display:inline-block;min-height:30px">Open</a>
<a href="/two" style="display:inline-block;min-height:30px">Open</a>
<button style="min-height:32px">Pay</button>
<button aria-label="Close" style="width:16px;height:16px;padding:0"></button><button aria-label="Next" style="width:16px;height:16px;padding:0"></button>
<video></video>
<div id="banner"><button></button></div>
</main></body></html>`;

const SHADOW = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shadow</title></head>
<body style="background:#fff;color:#111"><main><h1>Shadow</h1>
<my-card></my-card>
<script>
const host = document.querySelector('my-card');
const root = host.attachShadow({ mode: 'open' });
root.innerHTML = '<button></button>';
</script></main></body></html>`;

const INNER = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Inner</title></head>
<body style="background:#fff;color:#111"><main><h1>Inner</h1><img src="missing.png"></main></body></html>`;

const FRAME = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Frame</title></head>
<body style="background:#fff;color:#111"><main><h1>Frame</h1><iframe title="Inner page" src="/inner.html"></iframe></main></body></html>`;

test('new accessibility rules are known and unknown names are still rejected', () => {
  for (const rule of [
    'heading-order', 'color-contrast', 'aria-hidden-focus', 'main-landmark',
    'empty-heading', 'aria-valid', 'aria-structure', 'list-structure',
    'meta-viewport', 'target-size', 'video-captions', 'same-link-text',
  ]) {
    assert.ok(A11Y_RULES.includes(rule), rule);
    assert.deepEqual(normalizeA11yRules([rule]), [rule]);
  }
  assert.throws(() => normalizeA11yRules(['no-such-rule']), /Unknown accessibility rule/);
});

test('a11y options parse, filter by WCAG level, ignore and exclude', () => {
  assert.deepEqual(normalizeA11yOptions({ rules: ['image-alt'], ignore: ['heading-order'], wcag: 'AA', exclude: ['#banner'] }, 'step 1'), {
    rules: ['image-alt'],
    ignore: ['heading-order'],
    wcag: 'aa',
    exclude: ['#banner'],
  });
  assert.throws(() => normalizeA11yOptions({ nope: true }, 'step 1'), /unknown field "nope"/);
  assert.throws(() => normalizeA11yOptions({ ignore: ['nope'] }, 'step 1'), /Unknown accessibility rule/);
  assert.throws(() => normalizeA11yOptions({ wcag: 'AAA' }, 'step 1'), /must be "A" or "AA"/);

  const aa = selectA11yRules({ wcag: 'aa' });
  assert.ok(aa.includes('color-contrast'));
  assert.ok(aa.includes('target-size'));
  assert.ok(aa.includes('meta-viewport'));
  assert.ok(aa.includes('image-alt'));
  assert.ok(!aa.includes('same-link-text'));
  assert.ok(!aa.includes('heading-order'));

  const a = selectA11yRules({ wcag: 'a' });
  assert.ok(a.includes('image-alt'));
  assert.ok(!a.includes('target-size'));
  assert.ok(!a.includes('color-contrast'));
  assert.ok(!a.includes('meta-viewport'));

  const ignored = selectA11yRules({ ignore: ['color-contrast', 'image-alt'] });
  assert.ok(!ignored.includes('color-contrast'));
  assert.ok(!ignored.includes('image-alt'));
  assert.ok(ignored.includes('button-name'));
  assert.equal(selectA11yRules({}), undefined);
});

function runCli(cwd, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

test('a11y step finds the original rules, new rules and options', async (t) => {
  const pages = {
    '/good.html': GOOD,
    '/bad.html': BAD,
    '/bad2.html': BAD2,
    '/shadow.html': SHADOW,
    '/inner.html': INNER,
    '/frame.html': FRAME,
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const body = pages[url.pathname];
    if (!body) {
      res.writeHead(404);
      res.end('no');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const cwd = tmpDir();
  fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true });
  const write = (name, url, step) =>
    fs.writeFileSync(
      path.join(cwd, 'tests', name),
      `name: ${name}\nplatform: web\ntimeoutMs: 5000\ntarget:\n  url: ${base}${url}\nsteps:\n  - ${step}\n`,
    );

  write('good.yaml', '/good.html', 'a11y: {}');
  const good = await runCli(cwd, ['run', 'tests/good.yaml', '--json']);
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.match(JSON.parse(good.stdout).steps[0].detail, /no accessibility issues/);

  write('bad.yaml', '/bad.html', 'a11y: {}');
  const bad = await runCli(cwd, ['run', 'tests/bad.yaml', '--json']);
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  const error = JSON.parse(bad.stdout).steps[0].error;
  assert.match(error, /heading-order/);
  assert.match(error, /color-contrast/);
  assert.match(error, /aria-hidden-focus/);
  assert.match(error, /main-landmark/);

  write('filter.yaml', '/bad.html', 'a11y: { rules: [heading-order] }');
  const filtered = await runCli(cwd, ['run', 'tests/filter.yaml', '--json']);
  assert.equal(filtered.status, 1);
  const filteredError = JSON.parse(filtered.stdout).steps[0].error;
  assert.match(filteredError, /heading-order/);
  assert.doesNotMatch(filteredError, /color-contrast|main-landmark|aria-hidden-focus/);

  // New web rules: ARIA, lists, viewport, target size, video captions, empty heading, same link text.
  write('new.yaml', '/bad2.html', 'a11y: { rules: [empty-heading, aria-valid, aria-structure, list-structure, meta-viewport, target-size, video-captions, same-link-text] }');
  const more = await runCli(cwd, ['run', 'tests/new.yaml', '--json']);
  assert.equal(more.status, 1, more.stdout + more.stderr);
  const moreError = JSON.parse(more.stdout).steps[0].error;
  for (const rule of ['empty-heading', 'aria-valid', 'aria-structure', 'list-structure', 'meta-viewport', 'target-size', 'video-captions', 'same-link-text']) {
    assert.match(moreError, new RegExp(rule), rule);
  }

  // WCAG level A keeps level A rules and drops AA and best-practice rules.
  write('wcagA.yaml', '/bad2.html', 'a11y: { wcag: A }');
  const levelA = await runCli(cwd, ['run', 'tests/wcagA.yaml', '--json']);
  assert.equal(levelA.status, 1);
  const levelAError = JSON.parse(levelA.stdout).steps[0].error;
  assert.match(levelAError, /aria-valid/);
  assert.doesNotMatch(levelAError, /meta-viewport|target-size|same-link-text|empty-heading/);

  // Ignore removes rules.
  write('ignore.yaml', '/bad2.html', 'a11y: { rules: [target-size, meta-viewport], ignore: [target-size] }');
  const ignored = await runCli(cwd, ['run', 'tests/ignore.yaml', '--json']);
  assert.equal(ignored.status, 1);
  const ignoredError = JSON.parse(ignored.stdout).steps[0].error;
  assert.match(ignoredError, /meta-viewport/);
  assert.doesNotMatch(ignoredError, /target-size/);

  // Exclude skips a part of the page.
  write('exclude.yaml', '/bad2.html', 'a11y: { rules: [button-name], exclude: ["#banner"] }');
  const excluded = await runCli(cwd, ['run', 'tests/exclude.yaml', '--json']);
  assert.equal(excluded.status, 0, excluded.stdout + excluded.stderr);

  // Open shadow DOM is checked.
  write('shadow.yaml', '/shadow.html', 'a11y: { rules: [button-name] }');
  const shadow = await runCli(cwd, ['run', 'tests/shadow.yaml', '--json']);
  assert.equal(shadow.status, 1, shadow.stdout + shadow.stderr);
  assert.match(JSON.parse(shadow.stdout).steps[0].error, /button-name/);

  // Frames are checked too.
  write('frame.yaml', '/frame.html', 'a11y: { rules: [image-alt] }');
  const frame = await runCli(cwd, ['run', 'tests/frame.yaml', '--json']);
  assert.equal(frame.status, 1, frame.stdout + frame.stderr);
  assert.match(JSON.parse(frame.stdout).steps[0].error, /image-alt/);
});

test('embedded widgets respect frame boundaries without hiding real accessibility issues', async t => {
  const { chromium } = await import('playwright');
  const { auditAccessibility } = await import('../dist/core/a11y.js');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const shop = `<!doctype html><html lang="en"><title>Shop</title><body><main>
    <iframe title="Advertisement" src="https://ads.test/creative"></iframe>
    <iframe aria-label="Promo" srcdoc="<p>Sale</p>"></iframe>
    <iframe hidden srcdoc="<img id=hidden>"></iframe>
    <iframe title="Sandbox" sandbox srcdoc="<button id=sandboxed></button>"></iframe>
    <div id="excluded"><iframe title="Support" src="/widget"></iframe></div>
    <span id="name">Checkout</span><iframe aria-labelledby="name" src="/widget"></iframe>
  </main></body></html>`;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const body = url.host === 'ads.test' ? '<img id=ad><button id=vendor></button>'
      : url.pathname === '/widget' ? '<iframe title="Pay" srcdoc="<button id=pay></button>"></iframe>' : shop;
    return route.fulfill({ contentType: 'text/html', body });
  });
  await page.goto('https://shop.test/');
  const issues = await auditAccessibility(page, { exclude: ['#excluded'] });
  assert.deepEqual(issues.map(i => [i.rule, i.selector]), [['button-name', '#pay']]);
  assert.deepEqual(await auditAccessibility(page, { exclude: ['#excluded', '#pay'] }), []);

  // The parent is still responsible for naming a visible third-party frame.
  await page.locator('iframe[src*="ads.test"]').evaluate(el => el.removeAttribute('title'));
  assert.deepEqual((await auditAccessibility(page, ['frame-title'])).map(i => i.rule), ['frame-title']);
  await page.setContent('<iframe title="Offers" srcdoc="<p>Sale</p>"></iframe>');
  const top = await auditAccessibility(page, ['html-lang', 'document-title', 'main-landmark']);
  assert.deepEqual(top.map(i => i.rule), ['html-lang', 'document-title', 'main-landmark']);
});

test('rule selection is platform aware and happens before the issue limit', async t => {
  const { chromium } = await import('playwright');
  const { auditAccessibility } = await import('../dist/core/a11y.js');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const button = '<button style="width:16px;height:16px;padding:0" aria-label="Next"></button>';
  await page.setContent('<html lang="en-US-u-hc-h12"><body>' + button + '</body></html>');
  assert.deepEqual(await auditAccessibility(page, ['target-size', 'html-lang']), []);
  await page.setContent(button.repeat(2));
  assert.equal((await auditAccessibility(page, ['target-size'])).length, 2);
  await page.setContent('<img>'.repeat(1001) + '<button></button>');
  assert.deepEqual((await auditAccessibility(page, ['button-name'])).map(i => i.rule), ['button-name']);
  await assert.rejects(auditAccessibility(page, { exclude: ['['] }), /Invalid a11y.exclude/);
  await assert.rejects(auditAccessibility(page, { rules: ['touch-target'] }), /unavailable/);
  assert.throws(() => selectA11yRules({ rules: ['html-lang'] }, 'native'), /unavailable/);
  assert.throws(() => selectA11yRules({ exclude: ['main'] }, 'native'), /exclude/);
  assert.deepEqual(selectA11yRules({ rules: ['image-alt'], ignore: ['image-alt'] }, 'native'), []);
  await page.setContent('<div id="name">Page label</div><div id="host"></div>');
  await page.evaluate(() => {
    document.querySelector('#host').attachShadow({ mode: 'open' }).innerHTML =
      '<button aria-labelledby="name"></button><span style="color:#eee;background:white">Faint</span>';
  });
  const rules = ['aria-valid', 'button-name', 'color-contrast', 'duplicate-id'];
  const issues = await auditAccessibility(page, { rules });
  assert.deepEqual(issues.map(i => i.rule).sort(), ['aria-valid', 'button-name', 'color-contrast']);
  assert.deepEqual(await auditAccessibility(page, { rules, exclude: ['#host'] }), []);
  await page.evaluate(() => {
    document.querySelector('#host').shadowRoot.innerHTML += '<div id="name">Local label</div>';
  });
  assert.deepEqual(await auditAccessibility(page, { rules: ['duplicate-id', 'aria-valid', 'button-name'] }), []);
});
