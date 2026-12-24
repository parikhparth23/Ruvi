import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { explore } from '../dist/core/explore.js';
import { generateTest } from '../dist/core/generate.js';
import { PageDriver } from '../dist/drivers/page.js';

const url = 'https://shop.invalid/catalog/list';
const receipt = { expectVisible: '#receipt' };

test('Chromium cannot pass opposite checks on the same static error', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const driver = new PageDriver('web');
  driver.ctx = { timeoutMs: 500 };
  driver.page = page;
  await page.setContent('<p hidden>Checkout failed</p><p>CHECKOUT   FAILED</p>');
  await driver.expectText('Checkout failed');
  await assert.rejects(driver.expectNotText('Checkout failed'), /timeout/i);
  await assert.rejects(driver.expectHidden('p'), /timeout/i);
  await page.locator('p:visible').evaluate(node => { node.hidden = true; });
  await driver.expectNotText('Checkout failed');
  await driver.expectHidden('p');
  await page.close();
  await assert.rejects(driver.expectNotText('Checkout failed'), /closed/i);
});

function fixture(t, steps, triage = { isBug: true }) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-driver-'));
  const env = process.env;
  process.env = {
    HOME: cwd,
    MIDSCENE_MODEL_NAME: 'fixture',
    MIDSCENE_MODEL_BASE_URL: 'https://model.invalid/v1',
    MIDSCENE_MODEL_API_KEY: 'fixture',
  };
  t.after(() => {
    process.env = env;
    fs.rmSync(cwd, { recursive: true, force: true });
  });
  const prototype = PageDriver.prototype;
  t.mock.method(prototype, 'init', async () => {});
  t.mock.method(prototype, 'close', async () => {});
  t.mock.method(prototype, 'screenshot', async () => undefined);
  t.mock.method(prototype, 'snapshot', async () => ({ url, title: 'Shop', text: 'Cart', elements: [] }));
  t.mock.method(globalThis, 'fetch', async (_, request) => {
    const prompt = JSON.parse(request.body).messages[0].content;
    const content = prompt.includes('triage') ? triage
      : prompt.includes('exploratory') ? { cases: [{ title: 'Cart', steps }] }
      : { name: 'Cart', steps };
    return Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
  });
  return { cwd, url, platform: 'web', target: { url }, brief: 'Verify checkout' };
}

test('web navigation resolves paths, search and hash against the current HTTP document', async () => {
  const driver = new PageDriver('web');
  driver.ctx = { timeoutMs: 1000 };
  const visited = [url];
  driver.page = { url: () => visited.at(-1), goto: async target => visited.push(target) };
  for (const target of ['product', '?color=red', '#price', '/checkout']) await driver.goto(target);
  assert.deepEqual(visited.slice(1), [
    'https://shop.invalid/catalog/product',
    'https://shop.invalid/catalog/product?color=red',
    'https://shop.invalid/catalog/product?color=red#price',
    'https://shop.invalid/checkout',
  ]);
});

test('positive and negative checks share the same visible matches and step deadline', async () => {
  const driver = new PageDriver('web');
  driver.ctx = { timeoutMs: 75 };
  const waits = [];
  let closed = false;
  const locator = {
    filter(options) { assert.deepEqual(options, { visible: true }); return this; },
    first() { return this; },
    async waitFor(options) { waits.push(options); if (waits.length === 4) closed = true; },
  };
  driver.page = {
    isClosed: () => closed,
    locator: () => locator,
    getByText(text, options) {
      assert.equal(text, 'Payment failed');
      assert.equal(options.exact, false);
      return locator;
    },
  };
  await driver.expectText('Payment failed');
  await driver.expectNotText('Payment failed');
  await driver.expectVisible('.spinner');
  await assert.rejects(driver.expectHidden('.spinner'), /closed/i);
  assert.deepEqual(waits, ['visible', 'hidden', 'visible', 'hidden'].map(state => ({ state, timeout: 75 })));
});

test('a timed-out AI operation aborts and retires its page', async () => {
  const driver = new PageDriver('web');
  driver.ctx = { timeoutMs: 20 };
  let signal;
  let closed = false;
  driver.page = { close: async () => { closed = true; } };
  driver.agent = { act: async (_, options) => {
    signal = options.abortSignal;
    return new Promise(resolve => signal.addEventListener('abort', resolve));
  } };
  await assert.rejects(driver.aiAct('Submit'), /timed out after 20ms/);
  assert.ok(signal.aborted);
  assert.ok(closed);
});

test('Generate rejects unsupported output before model or browser work', async t => {
  const settings = fixture(t, [receipt]);
  await assert.rejects(generateTest({ ...settings, out: 'cart.txt' }), /yaml/i);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
  assert.equal(PageDriver.prototype.init.mock.callCount(), 0);
});

test('an intermediate check cannot replace a truncated or missing final check', async t => {
  const settings = fixture(t, [{ expectVisible: '#cart' }, { click: '#pay' }]);
  assert.equal((await explore({ ...settings, maxSteps: 1 })).status, 'error');
  await assert.rejects(generateTest(settings), /final check/);
});

test('neither web planner accepts a device launch', async t => {
  const settings = fixture(t, [{ launch: 'Calculator' }, receipt]);
  assert.equal((await explore(settings)).status, 'error');
  await assert.rejects(generateTest(settings), /launch/);
});

test('a saved failed case still includes its unexecuted final check', async t => {
  const settings = fixture(t, [{ click: '#pay' }, receipt], { isBug: false });
  t.mock.method(PageDriver.prototype, 'click', async () => { throw Error('Unavailable'); });
  const result = await explore({ ...settings, saveTests: true });
  assert.equal(result.cases[0].steps.length, 1);
  const saved = path.join(settings.cwd, result.cases[0].savedTest);
  assert.match(fs.readFileSync(saved, 'utf8'), /expectVisible/);
});

test('a replay on a different query result never confirms a generic timeout', async t => {
  const steps = [{ query: { name: 'panel', prompt: 'Active panel selector' } }, { expectVisible: '{{panel}}' }];
  const settings = fixture(t, steps);
  const seen = [];
  t.mock.method(PageDriver.prototype, 'aiQuery', async () => seen.length ? '#receipt' : '#cart');
  t.mock.method(PageDriver.prototype, 'expectVisible', async selector => {
    seen.push(selector);
    throw Error('Timeout waiting for panel');
  });
  const result = await explore(settings);
  assert.deepEqual(seen, ['#cart', '#receipt']);
  assert.equal(result.cases[0].steps[1].step.selector, '{{panel}}');
  assert.equal(result.bugs[0].confidence, 'suspected');
});

test('poll counts and quoted UI symptoms preserve reproduction despite malformed optional model fields', async t => {
  const settings = fixture(t, [receipt], { isBug: true, title: {}, severity: 2, actual: 7, expected: [] });
  let polls = 11;
  t.mock.method(PageDriver.prototype, 'expectVisible', async () => {
    throw Error(`locator.waitFor: Timeout 20000ms exceeded.\nCall log:\n  ${++polls} × locator resolved to hidden <p>Session closed</p>`);
  });
  const result = await explore(settings);
  assert.equal(result.status, 'failed');
  assert.equal(result.cases.length, 1);
  assert.equal(result.bugs[0].severity, 'medium');
  assert.equal(result.bugs[0].confidence, 'confirmed');
});
