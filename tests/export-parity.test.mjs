import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { expect } from '@playwright/test';
import { _electron } from 'playwright';
import ts from 'typescript';
import { exportSpecToPlaywright } from '../dist/core/playwright-export.js';
import { executeStep } from '../dist/core/runner.js';
import { parseSpec } from '../dist/core/spec.js';
import { PageDriver } from '../dist/drivers/page.js';

const file = path.resolve('tests', 'shop.yaml');
const electron = { platform: 'electron', target: { executable: './shop-app' } };
const shop = 'https://shop.invalid';

// Execute generated TypeScript with real Playwright assertions and local page/transport doubles.
async function replay(spec, page, { fetch, matcher = expect, close = async () => {} } = {}) {
  const code = exportSpecToPlaywright(parseSpec(JSON.stringify({ platform: 'web', ...spec }), file));
  const compiled = ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const cases = [];
  const register = Object.assign((title, run) => cases.push(run), {
    use() {},
    describe: (title, run) => run(),
    step: (title, run) => run(),
  });
  const launch = async () => ({ firstWindow: async () => page, close });
  vm.runInNewContext(compiled.outputText, {
    exports: {}, fetch, URL, AbortSignal,
    require: () => ({ test: register, expect: matcher, _electron: { launch } }),
  });
  assert.equal(cases.length, 1);
  await cases[0]({ page, browserName: spec.browser ?? 'chromium' });
}

test('saved request values use the original target and survive JSON serialization and matching', async () => {
  const calls = [];
  const name = 'sale "A"\nnext line';
  let current;
  const page = { goto: url => { current = url; }, url: () => current };
  const fetch = async (url, options) => {
    calls.push(url);
    if (calls.length === 1) return Response.json('A42');
    if (calls.length === 2) return Response.json(name);
    assert.equal(options.headers['x-id'], 'A42');
    assert.deepEqual(JSON.parse(options.body), { items: [{ name }] });
    return Response.json({ items: [{ name, price: 5 }] });
  };
  const items = [{ name: '{{name}}' }];
  await replay({
    target: { url: shop + '/checkout/' },
    steps: [
      { request: { url: '/id', save: 'id' } },
      { goto: 'https://help.invalid/' },
      { request: { url: 'items/{{id}}', save: 'name' } },
      { request: { url: '/order', method: 'POST', headers: { 'x-id': '{{id}}' }, json: { items }, expectJson: { items } } },
    ],
  }, page, { fetch });
  assert.deepEqual(calls, [shop + '/id', shop + '/checkout/items/A42', shop + '/order']);
});

test('requests reject a missing base and compare primitive JSON responses exactly', async () => {
  const page = { url: () => shop };
  const fetch = async () => Response.json(true);
  const check = (url, expectJson) => replay({ ...electron, steps: [{ request: { url, expectJson } }] }, page, { fetch });
  await check(shop, true);
  await assert.rejects(check(shop, false), /false/);
  await assert.rejects(check('/status', true), /target URL/);
});

test('exported JSON assertions match native object subsets, ordered arrays and scalar types', async t => {
  let response;
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(response));
  for (const [expected, actual, matches] of [
    [{}, [], false],
    [[], {}, false],
    [{ data: {} }, { data: [] }, false],
    [{ data: { 0: 'A' } }, { data: ['A'] }, false],
    [[{ info: {} }], [{ info: [] }], false],
    [[{ id: 1 }], [{ id: 1, extra: true }], true],
    [{ ids: [1, 2] }, { ids: [2, 1] }, false],
    [[1], [1, 2], false],
    [[1, 2], [1], false],
    [{ data: null }, {}, false],
    [{ data: null }, { data: null, extra: true }, true],
    [1, '1', false],
    [null, null, true],
  ]) {
    response = actual;
    const request = { url: shop, expectJson: expected };
    const native = () => executeStep({}, { kind: 'request', method: 'GET', ...request }, {}, 'web');
    const exported = () => replay({ steps: [{ request }] }, {}, { fetch });
    if (matches) {
      await native();
      await exported();
    } else {
      await assert.rejects(native(), /Response JSON/);
      await assert.rejects(exported(), /expected a JSON|missing JSON field|expect\(/i);
    }
  }
});

test('mock and unmock resolve saved values, escape special characters and preserve wildcards', async () => {
  let pattern, handler, removed, response;
  const page = {
    route: (regex, fn) => { pattern = regex; handler = fn; },
    unroute: regex => { removed = regex; },
  };
  const url = '/items/{{id}}?view=*';
  await replay({ steps: [
    { request: { url: shop, save: 'id' } },
    { mock: { url, json: { id: '{{id}}' }, headers: { 'x-id': '{{id}}' } } },
    { unmock: url },
  ] }, page, { fetch: async () => Response.json('A.42') });
  assert.ok(pattern.test(shop + '/items/A.42?view=grid'));
  assert.ok(!pattern.test(shop + '/items/AX42?view=grid'));
  assert.equal(String(removed), String(pattern));
  await handler({ fulfill: options => { response = options; } });
  assert.equal(response.headers['x-id'], 'A.42');
  assert.deepEqual(JSON.parse(response.body), { id: 'A.42' });
});

test('Electron goto resolves fixtures from the spec and links from the live HTTP document', async () => {
  const local = pathToFileURL(path.resolve(path.dirname(file), 'cart page.html')).href;
  for (const initial of ['about:blank', 'file:///app/index.html', shop + '/checkout/index.html']) {
    let current = initial;
    const page = { url: () => current, goto: url => { current = url; } };
    await replay({ ...electron, steps: [{ goto: './cart page.html?x=1' }, { goto: '#pay' }] }, page);
    const base = initial.startsWith('https:') ? shop + '/checkout/cart%20page.html' : local;
    assert.equal(current, base + '?x=1#pay');
  }
});

test('native Electron routing uses the launched app context', async t => {
  const context = { route: t.mock.fn(async () => {}), unroute: t.mock.fn(async () => {}) };
  const page = { on() {}, context: () => context };
  t.mock.method(_electron, 'launch', async () => ({
    firstWindow: async () => page, context: () => context, close: async () => {},
  }));
  const driver = new PageDriver('electron');
  t.after(() => driver.close());
  await driver.init({ executable: fileURLToPath(import.meta.url) }, path.dirname(file), {
    artifactsDir: path.dirname(file), timeoutMs: 500, onLog() {},
  });
  await driver.mock({ url: '/pay', body: 'ok' });
  await driver.unmock('/pay');
  assert.equal(context.route.mock.callCount(), 1);
  assert.equal(context.unroute.mock.callCount(), 1);
});

test('exported network steps reconnect, reuse one CDP session and reset limits in after', async () => {
  const calls = [];
  const session = { send: async (method, params) => calls.push([method, params && { ...params }]) };
  const context = {
    setOffline: async state => calls.push(['offline', state]),
    newCDPSession: async () => { calls.push(['session']); return session; },
  };
  await replay({
    before: [{ network: 'offline' }],
    steps: [{ network: '4g' }, { network: { latencyMs: 20, uploadKbps: 250 } }],
    after: [{ network: 'reset' }],
  }, { context: () => context });
  assert.deepEqual(calls, [
    ['offline', true], ['offline', false], ['session'], ['Network.enable', undefined],
    ['Network.emulateNetworkConditions', { offline: false, latency: 50, downloadThroughput: 1250000, uploadThroughput: 625000 }],
    ['offline', false],
    ['Network.emulateNetworkConditions', { offline: false, latency: 20, downloadThroughput: -1, uploadThroughput: 31250 }],
    ['Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }],
    ['offline', false],
  ]);
});

test('Playwright export keeps offline portable and rejects unsupported throttling', async () => {
  for (const config of [electron, { browser: 'firefox' }, { browser: 'webkit' }]) {
    const offline = [];
    const page = { context: () => ({ setOffline: async value => offline.push(value) }) };
    await replay({ ...config, steps: [{ network: 'airplane' }, { network: 'online' }] }, page);
    assert.deepEqual(offline, [true, false]);
    await assert.rejects(replay({ ...config, steps: [{ network: '3g' }] }, page), /chromium web tests/i);
  }
});
