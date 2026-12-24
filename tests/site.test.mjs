import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { startServer } from '../dist/server/server.js';

let browser, server, origin;
before(async () => {
  server = await startServer({ port: 0, testsDir: 'examples/tests' });
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.close();
});

async function landing(t) {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    return url.origin === origin ? route.continue() : route.abort();
  });
  await page.goto(origin);
  return page;
}

test('checkout demo catches the double discount, verifies the fix and resets', async (t) => {
  const page = await landing(t);
  const demo = page.locator('#try-demo');
  async function check(total, status) {
    await demo.locator('#check-cart').click();
    await demo.locator('#cart-status').filter({ hasText: status }).waitFor();
    assert.ok((await demo.locator('#shop-total').innerText()).includes(total));
  }
  await check('$118.40', /fail/i);
  await demo.locator('#fix-cart').click();
  assert.doesNotMatch(await demo.locator('#cart-status').innerText(), /verified/i);
  await check('$133.20', /verified/i);
  await demo.locator('#reset-cart').click();
  await check('$118.40', /fail/i);
});

test('tabbing out of the mobile menu and advancing checkout keeps focus visible', async (t) => {
  const page = await landing(t);
  async function visibleFocus(selector) {
    assert.ok(await page.locator(selector).evaluate(el => {
      const rect = el.getBoundingClientRect();
      return document.activeElement === el && rect.bottom <= innerHeight &&
        rect.top >= document.querySelector('header').getBoundingClientRect().bottom;
    }), selector);
  }
  await page.setViewportSize({ width: 320, height: 568 });
  await page.locator('#menuBtn').press('Enter');
  await page.locator('#mobileNav a').last().press('Tab');
  assert.equal(await page.locator('#menuBtn').getAttribute('aria-expanded'), 'false');
  await visibleFocus('.hero a[href="#try-demo"]');

  await page.setViewportSize({ width: 375, height: 634 });
  await page.keyboard.press('Enter');
  await page.locator('#check-cart').evaluate(el => el.scrollIntoView({ block: 'end' }));
  await page.locator('#check-cart').press('Enter');
  await visibleFocus('#fix-cart');
  await page.keyboard.press('Enter');
  await visibleFocus('#check-cart');
});

test('copying an install command keeps keyboard focus during and after the write', async (t) => {
  const page = await landing(t);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: () => new Promise(resolve => { window.finishCopy = resolve; }) },
    });
  });
  const button = page.locator('#setup .copy').first();
  await button.press('Enter');
  assert.equal(await button.getAttribute('aria-disabled'), 'true');
  assert.ok(await button.evaluate(el => el.matches(':focus')));
  await page.evaluate(() => window.finishCopy());
  await button.filter({ hasText: 'Copied' }).waitFor();
  assert.ok(await button.evaluate(el => el.matches(':focus')));
});

test('each screenshot links to a distinct full image served locally', async (t) => {
  const page = await landing(t);
  const images = await page.locator('#screenshots img').all();
  assert.equal(images.length, 3);
  const links = new Set();
  for (const image of images) {
    await image.scrollIntoViewIfNeeded();
    await image.evaluate((img) => img.decode());
    const href = await image.evaluate((img) => img.closest('a[href]')?.href);
    assert.equal(new URL(href).origin, origin);
    links.add(href);
    await image.click();
    assert.equal(await page.locator('#viewer[open] img').getAttribute('src'), await image.getAttribute('src'));
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#viewer').isVisible(), false);
    const file = await page.request.get(href, { maxRedirects: 0 });
    assert.equal(file.status(), 200);
    assert.match(file.headers()['content-type'], /^image\//);
  }
  assert.equal(links.size, 3);
});

test('header and footer link to RUVI on GitHub and Discord', async (t) => {
  const page = await landing(t);
  const destinations = {
    GitHub: 'https://github.com/parikhparth23/Ruvi',
    Discord: 'https://discord.gg/dG7m3GevBP',
  };
  for (const [name, href] of Object.entries(destinations)) {
    const header = page.locator('header').getByRole('link', { name: 'RUVI on ' + name, exact: true });
    const footer = page.locator('footer').getByRole('link', { name, exact: true });
    for (const link of [header, footer]) {
      assert.ok(await link.isVisible());
      assert.equal(await link.getAttribute('href'), href);
      assert.ok(await link.locator('svg').evaluate(svg => svg.getBBox().width > 0));
    }
    assert.equal(await footer.innerText(), name);
  }
});

test('npm metadata is opt-in and a missing package never shows invented numbers', async (t) => {
  const page = await landing(t);
  const button = page.locator('#npm-info');
  const status = page.locator('#npm-status');
  let available = false;
  let downloads = 0;
  await page.route('https://registry.npmjs.org/ruviqa/latest', route => available
    ? route.fulfill({ json: { name: 'ruviqa', version: '1.2.3' } })
    : route.fulfill({ status: 404 }));
  await page.route('https://api.npmjs.org/downloads/point/last-week/ruviqa', route => {
    downloads++;
    return route.fulfill({ json: { downloads: 123 } });
  });
  await page.reload();
  assert.equal(await status.innerText(), '');
  await button.press('Enter');
  await status.filter({ hasText: 'unavailable' }).waitFor();
  assert.ok(await button.evaluate(el => el.matches(':focus')));
  assert.equal(downloads, 0);
  available = true;
  await button.press('Enter');
  await status.filter({ hasText: '123 downloads' }).waitFor();
  assert.ok(await button.evaluate(el => el.matches(':focus')));
  assert.match(await status.innerText(), /v1\.2\.3/);
  assert.equal(downloads, 1);
});

test('a static build uses its public subpath for previews and bundles local guides', (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-site-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const base = 'https://example.org/project/';
  execFileSync(process.execPath, ['scripts/build-site.mjs', out, base]);
  const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
  const icon = html.match(/<link rel="icon"[^>]*href="([^"]+)"/)?.[1];
  assert.ok(icon);
  assert.equal(new URL(icon, base).pathname, '/project/favicon.ico');
  assert.deepEqual(fs.readFileSync(path.join(out, 'favicon.ico')), fs.readFileSync('site/favicon.ico'));
  assert.ok(html.includes('property="og:url" content="' + base + '"'));
  for (const key of ['og:image', 'twitter:image']) {
    assert.ok(html.includes(key + '" content="' + base + 'media/ruvi-social.png"'));
  }
  const banner = fs.readFileSync(path.join(out, 'media/ruvi-social.png'));
  assert.deepEqual([banner.readUInt32BE(16), banner.readUInt32BE(20)], [1200, 630]);
  assert.doesNotMatch(html, /data-guide=/);
  for (const [_, asset] of html.matchAll(/(?:src|href|poster)="(media\/[^"]+)"/g)) {
    assert.ok(fs.existsSync(path.join(out, asset)), asset);
  }
});
