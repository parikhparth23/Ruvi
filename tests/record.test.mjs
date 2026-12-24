import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { recordFlow } from '../dist/core/record.js';

function deepCard(product, depth) {
  const open = '<div>'.repeat(depth);
  const close = '</div>'.repeat(depth);
  return `<article data-product="${product}">${open}<button type="button">Add to cart</button>${close}</article>`;
}

test('recording validates output before opening a browser', async () => {
  await assert.rejects(recordFlow({ url: './shop.html', out: 'cart.txt' }), /\.yaml/i);
});

test('recording preserves a typed search before Enter and follows the next document', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-nav-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(cwd, 'shop.html'), `
    <input id="search"><a href="results.html" id="go">Search</a>
    <script>
      setTimeout(() => {
        const field = document.querySelector('#search');
        field.value = 'headphones';
        field.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}));
        field.dispatchEvent(new Event('change', {bubbles:true}));
        document.querySelector('#go').click();
      }, 100);
    </script>`);
  fs.writeFileSync(path.join(cwd, 'results.html'), `
    <button id="buy">Buy</button>
    <script>document.querySelector('#buy').click()</script>`);
  const result = await recordFlow({ cwd, url: 'shop.html', out: 'search.yaml', durationSec: 2, headless: true });
  assert.deepEqual(result.steps, [
    { kind: 'fill', selector: '#search', value: 'headphones' },
    { kind: 'press', key: 'Enter' },
    { kind: 'click', selector: '#go' },
    { kind: 'click', selector: '#buy' },
  ]);
});

test('recorder selects the clicked product in deeply nested cards', async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-record-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const html = `<!doctype html><html><body><main><section>${deepCard('A', 12)}${deepCard('B', 12)}</section></main>
<script>setTimeout(() => document.querySelectorAll('button')[1].click(), 800);</script></body></html>`;
  fs.writeFileSync(path.join(cwd, 'shop.html'), html);

  const recorded = await recordFlow({
    url: 'shop.html',
    cwd,
    headless: true,
    durationSec: 2.2,
    out: 'recorded.yaml',
  });
  assert.equal(recorded.steps.length, 1);
  assert.equal(recorded.steps[0].kind, 'click');
  const selector = recorded.steps[0].selector;

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(path.join(cwd, 'shop.html')).href);
    const matches = page.locator(selector);
    assert.equal(await matches.count(), 1, `selector must match one button: ${selector}`);
    const product = await matches.first().evaluate((el) => el.closest('[data-product]')?.getAttribute('data-product'));
    assert.equal(product, 'B');
  } finally {
    await browser.close();
  }
});
