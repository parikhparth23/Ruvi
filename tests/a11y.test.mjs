import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { A11Y_RULES, normalizeA11yRules } from '../dist/core/a11y.js';

const CLI = path.resolve('dist/cli.js');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-a11y-'));
}

const GOOD = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Good page</title></head>
<body style="background:#fff;color:#111"><main><h1>Shop</h1><h2>Cart</h2><p>Hello there</p><button>Pay</button></main></body></html>`;

const BAD = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Bad page</title></head>
<body style="background:#fff;color:#111">
<h1>Shop</h1>
<h3>Cart</h3>
<p style="background:#fff;color:#bbbbbb">Too faint to read</p>
<div aria-hidden="true"><button>Hidden but focusable</button></div>
</body></html>`;

test('new accessibility rules are known and unknown names are still rejected', () => {
  for (const rule of ['heading-order', 'color-contrast', 'aria-hidden-focus', 'main-landmark']) {
    assert.ok(A11Y_RULES.includes(rule), rule);
    assert.deepEqual(normalizeA11yRules([rule]), [rule]);
  }
  assert.throws(() => normalizeA11yRules(['no-such-rule']), /Unknown accessibility rule/);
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

test('a11y step finds heading order, contrast, aria-hidden focus and missing main', async (t) => {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const body = url.pathname === '/good.html' ? GOOD : url.pathname === '/bad.html' ? BAD : '';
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

  fs.writeFileSync(
    path.join(cwd, 'tests', 'good.yaml'),
    `name: Good a11y\nplatform: web\ntimeoutMs: 5000\ntarget:\n  url: ${base}/good.html\nsteps:\n  - a11y: {}\n`,
  );
  const good = await runCli(cwd, ['run', 'tests/good.yaml', '--json']);
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.match(JSON.parse(good.stdout).steps[0].detail, /no accessibility issues/);

  fs.writeFileSync(
    path.join(cwd, 'tests', 'bad.yaml'),
    `name: Bad a11y\nplatform: web\ntimeoutMs: 5000\ntarget:\n  url: ${base}/bad.html\nsteps:\n  - a11y: {}\n`,
  );
  const bad = await runCli(cwd, ['run', 'tests/bad.yaml', '--json']);
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  const error = JSON.parse(bad.stdout).steps[0].error;
  assert.match(error, /heading-order/);
  assert.match(error, /color-contrast/);
  assert.match(error, /aria-hidden-focus/);
  assert.match(error, /main-landmark/);

  fs.writeFileSync(
    path.join(cwd, 'tests', 'filter.yaml'),
    `name: Filter a11y\nplatform: web\ntimeoutMs: 5000\ntarget:\n  url: ${base}/bad.html\nsteps:\n  - a11y: { rules: [heading-order] }\n`,
  );
  const filtered = await runCli(cwd, ['run', 'tests/filter.yaml', '--json']);
  assert.equal(filtered.status, 1);
  const filteredError = JSON.parse(filtered.stdout).steps[0].error;
  assert.match(filteredError, /heading-order/);
  assert.doesNotMatch(filteredError, /color-contrast|main-landmark|aria-hidden-focus/);
});
