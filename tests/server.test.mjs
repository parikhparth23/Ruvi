import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Script } from 'node:vm';
import { startServer } from '../dist/server/server.js';
import { editorHtml } from '../dist/server/editor-ui.js';
import { parseSpec } from '../dist/core/spec.js';
import { approvePendingVisual, listPendingVisuals, savePendingVisual } from '../dist/core/visual.js';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-server-'));
}

const TOKEN = 'test-token-123';
const VALID_YAML = `name: Server test
platform: web
steps:
  - expectVisible: "h1"
`;

async function start() {
  const cwd = tmpDir();
  const testsDir = path.join(cwd, 'tests');
  fs.mkdirSync(testsDir, { recursive: true });
  fs.writeFileSync(path.join(testsDir, 'a.yaml'), VALID_YAML);
  const server = await startServer({ port: 0, testsDir, cwd, token: TOKEN });
  const addr = server.address();
  const base = `http://127.0.0.1:${addr.port}`;
  return { server, base, cwd, testsDir };
}

test('landing page media resolves from the server root and the site directory', async (t) => {
  const { server, base, cwd } = await start();
  t.after(() => server.close());
  const media = path.join(cwd, 'site', 'media');
  fs.mkdirSync(media, { recursive: true });
  fs.writeFileSync(path.join(media, 'demo.webm'), 'video');
  for (const page of ['/', '/landing', '/site/index.html']) {
    const asset = new URL('media/demo.webm', base + page);
    const response = await fetch(asset);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'video');
  }
  assert.equal((await fetch(base + '/media/missing.webm')).status, 404);
});

test('app pages share a public favicon even outside the RUVI checkout', async (t) => {
  const { server, base } = await start();
  t.after(() => server.close());
  const icon = await fetch(base + '/favicon.ico');
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('content-type'), 'image/x-icon');
  const data = Buffer.from(await icon.arrayBuffer());
  assert.deepEqual([...data.subarray(0, 4)], [0, 0, 1, 0]);
  for (const page of ['/app', '/app/editor', '/app/gallery']) {
    const html = await (await fetch(base + page, { headers: { 'x-ruvi-token': TOKEN } })).text();
    const href = html.match(/<link rel="icon"[^>]*href="([^"]+)"/)?.[1];
    assert.ok(href?.startsWith('/favicon.ico?'));
    const head = await fetch(new URL(href, base + page), { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get('content-length')), data.length);
  }
});

test('server binds 127.0.0.1 and requires the access token', async (t) => {
  const { server, base } = await start();
  t.after(() => server.close());
  assert.equal(server.address().address, '127.0.0.1');

  assert.equal((await fetch(`${base}/api/tests`)).status, 401);
  assert.equal((await fetch(`${base}/app`)).status, 401);
  assert.equal((await fetch(`${base}/runs/x/result.json`)).status, 401);

  const ok = await fetch(`${base}/api/tests`, { headers: { 'x-ruvi-token': TOKEN } });
  assert.equal(ok.status, 200);
  const list = await ok.json();
  assert.equal(list.length, 1);

  const page = await fetch(`${base}/app?token=${TOKEN}`);
  assert.equal(page.status, 200);
  const html = await page.text();
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length > 0, 'Expected the dashboard client script');
  for (const [, source] of scripts) {
    new Script(source, { filename: 'dashboard-inline.js' });
  }
  const cookie = page.headers.get('set-cookie') ?? '';
  assert.match(cookie, /ruvi_token=test-token-123; HttpOnly; SameSite=Strict/);
  const withCookie = await fetch(`${base}/api/tests`, { headers: { cookie: `ruvi_token=${TOKEN}` } });
  assert.equal(withCookie.status, 200);
});

test('server rejects foreign Host, cross-origin and non-JSON writes', async (t) => {
  const { server, base } = await start();
  t.after(() => server.close());

  const hostStatus = await new Promise((resolve, reject) => {
    const req = http.request(
      `${base}/api/tests`,
      { headers: { Host: 'evil.example', 'x-ruvi-token': TOKEN } },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on('error', reject);
    req.end();
  });
  assert.equal(hostStatus, 421);

  const cross = await fetch(`${base}/api/test`, {
    method: 'PUT',
    headers: { 'x-ruvi-token': TOKEN, 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ file: 'tests/a.yaml', yaml: VALID_YAML }),
  });
  assert.equal(cross.status, 403);

  const textPlain = await fetch(`${base}/api/test`, {
    method: 'PUT',
    headers: { 'x-ruvi-token': TOKEN, 'content-type': 'text/plain' },
    body: JSON.stringify({ file: 'tests/a.yaml', yaml: VALID_YAML }),
  });
  assert.equal(textPlain.status, 415);
});

test('server confines files to the tests folder and accepts only http(s) URLs', async (t) => {
  const { server, base, testsDir } = await start();
  t.after(() => server.close());
  const headers = { 'x-ruvi-token': TOKEN, 'content-type': 'application/json' };

  const outside = await fetch(`${base}/api/test`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ file: '../evil.yaml', yaml: VALID_YAML }),
  });
  assert.equal(outside.status, 403);

  const inside = await fetch(`${base}/api/test`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ file: 'tests/b.yaml', yaml: VALID_YAML }),
  });
  assert.equal(inside.status, 200);
  assert.equal(fs.existsSync(path.join(testsDir, 'b.yaml')), true);

  const fileUrl = await fetch(`${base}/api/editor/session`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ url: 'file:///etc/passwd' }),
  });
  assert.equal(fileUrl.status, 400);

  const outOutside = await fetch(`${base}/api/generate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ url: 'https://example.com', out: '../out.yaml' }),
  });
  assert.equal(outOutside.status, 403);

  const badUrl = await fetch(`${base}/api/generate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ url: 'file:///etc/passwd' }),
  });
  assert.equal(badUrl.status, 400);
});

test('renaming a saved test cannot replace another test file', async (t) => {
  const { server, base, testsDir } = await start();
  t.after(() => server.close());
  const headers = { 'x-ruvi-token': TOKEN, 'content-type': 'application/json' };
  const other = 'name: Keep me\nplatform: web\nsteps:\n  - wait: 5\n';
  fs.writeFileSync(path.join(testsDir, 'b.yaml'), other);

  const overwrite = await fetch(`${base}/api/test`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      file: 'tests/b.yaml',
      yaml: 'name: Replaced\nplatform: web\nsteps:\n  - wait: 1\n',
      original: 'tests/a.yaml',
    }),
  });
  assert.equal(overwrite.status, 409);
  assert.equal(fs.readFileSync(path.join(testsDir, 'b.yaml'), 'utf8'), other);

  const renamed = await fetch(`${base}/api/test`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      file: 'tests/c.yaml',
      yaml: 'name: Renamed\nplatform: web\nsteps:\n  - wait: 1\n',
      original: 'tests/a.yaml',
    }),
  });
  assert.equal(renamed.status, 200);
  assert.equal(fs.existsSync(path.join(testsDir, 'c.yaml')), true);
  assert.match(fs.readFileSync(path.join(testsDir, 'a.yaml'), 'utf8'), /Server test/);

  const sameFile = await fetch(`${base}/api/test`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      file: 'tests/a.yaml',
      yaml: 'name: Edited\nplatform: web\nsteps:\n  - wait: 2\n',
      original: 'tests/a.yaml',
    }),
  });
  assert.equal(sameFile.status, 200);
  assert.match(fs.readFileSync(path.join(testsDir, 'a.yaml'), 'utf8'), /Edited/);

  assert.match(editorHtml, /original: currentFile/);
});

test('server lists, approves and rejects pending visual baselines', async (t) => {
  const { server, base, cwd, testsDir } = await start();
  t.after(() => server.close());
  const headers = { 'x-ruvi-token': TOKEN, 'content-type': 'application/json' };
  const specFile = path.join(testsDir, 'a.yaml');
  const spec = parseSpec(VALID_YAML, specFile);
  const png = Buffer.from('fake-candidate-png');
  const saved = savePendingVisual(
    { spec, cwd, runDir: path.join(cwd, 'runs', 'run-1'), stepIndex: 1, dryRun: false },
    'checkout screen',
    png,
    { diffPercent: 4.2, detail: '4.2% of pixels differ (allowed 0.1%)' },
  );

  assert.equal((await fetch(`${base}/api/visual/pending`)).status, 401);
  const pending = await (await fetch(`${base}/api/visual/pending`, { headers })).json();
  assert.equal(pending.pending.length, 1);
  assert.equal(pending.pending[0].id, saved.id);
  assert.equal(pending.pending[0].name, 'checkout screen');
  assert.equal(pending.pending[0].testFile, undefined);
  assert.equal(pending.pending[0].specFile, 'tests/a.yaml');
  assert.match(pending.pending[0].sha256, /^[0-9a-f]{64}$/);
  assert.equal(pending.pending[0].sha256, saved.sha256);

  const image = await fetch(`${base}/api/visual/image?id=${encodeURIComponent(saved.id)}`, { headers });
  assert.equal(image.status, 200);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  assert.equal((await fetch(`${base}/api/visual/image?id=../etc`, { headers })).status, 404);

  const appHtml = await (await fetch(`${base}/app?token=${TOKEN}`)).text();
  assert.match(appHtml, /Pending visual changes/);
  assert.match(appHtml, /Approve baseline/);
  assert.match(appHtml, /data-sha=/);

  const bad = await fetch(`${base}/api/visual/approve`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ id: '../escape', sha256: saved.sha256 }),
  });
  assert.equal(bad.status, 400);
  const noHash = await fetch(`${base}/api/visual/approve`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ id: saved.id }),
  });
  assert.equal(noHash.status, 400);
  assert.match((await noHash.json()).error, /sha256/);
  const unknown = await fetch(`${base}/api/visual/approve`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ id: 'does-not-exist', sha256: saved.sha256 }),
  });
  assert.equal(unknown.status, 404);

  const approved = await fetch(`${base}/api/visual/approve`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ id: saved.id, sha256: pending.pending[0].sha256 }),
  });
  assert.equal(approved.status, 200);
  const approvedJson = await approved.json();
  assert.equal(approvedJson.ok, true);
  assert.equal(fs.existsSync(path.join(cwd, approvedJson.approved.baseline)), true);
  assert.deepEqual(fs.readFileSync(path.join(cwd, approvedJson.approved.baseline)), png);
  const empty = await (await fetch(`${base}/api/visual/pending`, { headers })).json();
  assert.equal(empty.pending.length, 0);

  const saved2 = savePendingVisual(
    { spec, cwd, runDir: path.join(cwd, 'runs', 'run-2'), stepIndex: 1, dryRun: false },
    'checkout screen',
    png,
    { diffPercent: 1, detail: '1% differ' },
  );
  const rejected = await fetch(`${base}/api/visual/reject`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ id: saved2.id }),
  });
  assert.equal(rejected.status, 200);
  const afterReject = await (await fetch(`${base}/api/visual/pending`, { headers })).json();
  assert.equal(afterReject.pending.length, 0);
  assert.equal((await fetch(`${base}/api/visual/image?id=${encodeURIComponent(saved2.id)}`, { headers })).status, 404);
});

test('approving a pending visual keeps the baseline inside the project even with tampered metadata', async (t) => {
  const { server, cwd, testsDir } = await start();
  t.after(() => server.close());
  const specFile = path.join(testsDir, 'a.yaml');
  const spec = parseSpec(VALID_YAML, specFile);
  const png = Buffer.from('fake-candidate-png-tampered');
  const saved = savePendingVisual(
    { spec, cwd, runDir: path.join(cwd, 'runs', 'run-1'), stepIndex: 1, dryRun: false },
    'checkout screen',
    png,
    { diffPercent: 2, detail: '2% differ' },
  );
  const metaFile = path.join(cwd, '.ruvi', 'visual-pending', saved.id, 'meta.json');
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  meta.specFile = '../../outside/spec.yaml';
  meta.name = '../../escape-visual';
  meta.baseline = '../../escape-visual.png';
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2));

  // Tampered metadata no longer matches the saved review hash.
  assert.throws(() => approvePendingVisual(cwd, saved.id, saved.sha256), /changed since review/i);
  const listing = listPendingVisuals(cwd);
  assert.equal(listing.length, 0);
  assert.equal(fs.existsSync(path.resolve(cwd, '..', 'escape-visual.png')), false);
  assert.equal(fs.existsSync(path.resolve(cwd, '..', '..', 'escape-visual.png')), false);
  assert.equal(fs.existsSync(path.join(cwd, '.ruvi', 'visual-pending', saved.id)), true);
  assert.equal(fs.existsSync(path.join(cwd, 'visual-baselines')), false);
});

test('visual approval is bound to the exact screenshot the reviewer listed', async (t) => {
  const { server, base, cwd, testsDir } = await start();
  t.after(() => server.close());
  const headers = { 'x-ruvi-token': TOKEN, 'content-type': 'application/json' };
  const specFile = path.join(testsDir, 'a.yaml');
  const spec = parseSpec(VALID_YAML, specFile);
  const ctx = { spec, cwd, runDir: path.join(cwd, 'runs', 'run-1'), stepIndex: 1, dryRun: false };
  const pngA = Buffer.from('reviewed-screenshot-A');
  const pngB = Buffer.from('unseen-screenshot-B');
  const first = savePendingVisual(ctx, 'checkout screen', pngA, { diffPercent: 3, detail: '3% differ' });
  const listed = await (await fetch(`${base}/api/visual/pending`, { headers })).json();
  const seenSha = listed.pending[0].sha256;
  assert.equal(seenSha, first.sha256);

  // A new run replaces the pending candidate for the same test and screenshot name.
  const second = savePendingVisual(ctx, 'checkout screen', pngB, { diffPercent: 5, detail: '5% differ' });
  assert.equal(second.id, first.id);
  assert.notEqual(second.sha256, seenSha);

  const stale = await fetch(`${base}/api/visual/approve`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ id: first.id, sha256: seenSha }),
  });
  assert.equal(stale.status, 409);
  assert.match((await stale.json()).error, /changed since review/i);
  assert.equal(fs.existsSync(path.join(cwd, 'visual-baselines')), false);

  // Changing candidate.png without updating meta.json hides it and blocks approval.
  const candidate = path.join(cwd, '.ruvi', 'visual-pending', first.id, 'candidate.png');
  fs.writeFileSync(candidate, Buffer.from('swapped-C'));
  assert.equal((await (await fetch(`${base}/api/visual/pending`, { headers })).json()).pending.length, 0);
  assert.equal((await fetch(`${base}/api/visual/image?id=${encodeURIComponent(first.id)}`, { headers })).status, 404);
  const swapped = await fetch(`${base}/api/visual/approve`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ id: first.id, sha256: second.sha256 }),
  });
  assert.equal(swapped.status, 409);

  // Reviewing and approving the current candidate works.
  const refreshed = savePendingVisual(ctx, 'checkout screen', pngB, { diffPercent: 5, detail: '5% differ' });
  const listed2 = await (await fetch(`${base}/api/visual/pending`, { headers })).json();
  assert.equal(listed2.pending[0].sha256, refreshed.sha256);
  const approved = await fetch(`${base}/api/visual/approve`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ id: refreshed.id, sha256: listed2.pending[0].sha256 }),
  });
  assert.equal(approved.status, 200);
  const approvedBody = await approved.json();
  assert.deepEqual(fs.readFileSync(path.join(cwd, approvedBody.approved.baseline)), pngB);
});
