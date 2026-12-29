import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PageDriver } from '../dist/drivers/page.js';
import { runSpec } from '../dist/core/runner.js';
import { parseSpec } from '../dist/core/spec.js';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-locale-'));
}

const specText = (extra = '') => `platform: web\nname: Locale check\n${extra}steps:\n  - wait: 1\n`;

test('locale and timezone parse to canonical values', () => {
  const cwd = tmpDir();
  const spec = parseSpec(specText('locale: de-de\ntimezone: europe/berlin\n'), path.join(cwd, 'loc.yaml'));
  assert.equal(spec.locale, 'de-DE');
  assert.equal(spec.timezone, 'Europe/Berlin');
});

test('invalid locale and timezone are rejected with a clear message', () => {
  const cwd = tmpDir();
  const file = path.join(cwd, 'loc.yaml');
  assert.throws(() => parseSpec(specText('locale: "not a locale"\n'), file), /not a valid locale/);
  assert.throws(() => parseSpec(specText('timezone: Mars/Olympus\n'), file), /not a valid time zone/);
  assert.throws(() => parseSpec(specText('locale: ""\n'), file), /needs a locale/);
});

test('mobile locale reaches format checks without changing the device time zone', async t => {
  const { DeviceDriver } = await import('../dist/drivers/device.js');
  const cwd = tmpDir();
  const locales = [];
  for (const key of ['init', 'close']) t.mock.method(DeviceDriver.prototype, key, async () => {});
  t.mock.method(DeviceDriver.prototype, 'i18nAudit', async request => {
    locales.push(request.locale);
    return [];
  });
  for (const platform of ['android', 'ios']) {
    const file = path.join(cwd, platform + '.yaml');
    const yaml = 'platform: ' + platform + '\nlocale: de-DE\nsteps:\n' +
      '  - i18n: { date: "2026-12-31", currency: { amount: 1234.5, code: EUR } }\n';
    const spec = parseSpec(yaml, file);
    const original = await runSpec(spec, { cwd });
    assert.equal(original.status, 'passed');
    assert.equal(original.locale, 'de-DE');
    const override = await runSpec(spec, { cwd, locale: 'fr-FR' });
    assert.notEqual(override.specHash, original.specHash);
    assert.throws(() => parseSpec(yaml + 'timezone: Europe/Berlin\n', file), /"timezone" is only for platform web/);
  }
  assert.deepEqual(locales, ['de-DE', 'fr-FR', 'de-DE', 'fr-FR']);
});

test('Electron i18n inherits the expected locale and respects run and step overrides', async t => {
  const cwd = tmpDir();
  const file = path.join(cwd, 'electron.yaml');
  const yaml = [
    'platform: electron',
    'locale: de-de',
    'steps:',
    '  - i18n: { number: 1234.5 }',
    '  - i18n: fr-FR',
  ].join('\n');
  const spec = parseSpec(yaml, file);
  const seen = [];
  for (const key of ['init', 'close']) t.mock.method(PageDriver.prototype, key, async () => {});
  t.mock.method(PageDriver.prototype, 'i18nAudit', async req => {
    seen.push(req.locale);
    return [];
  });
  const original = await runSpec(spec, { cwd });
  const override = await runSpec(spec, { cwd, locale: 'en-US' });
  assert.equal(original.status, 'passed');
  assert.equal(override.status, 'passed');
  assert.equal(original.locale, 'de-DE');
  assert.equal(override.locale, 'en-US');
  assert.notEqual(original.specHash, override.specHash);
  assert.deepEqual(seen, ['de-DE', 'fr-FR', 'en-US', 'fr-FR']);
  assert.throws(() => parseSpec(yaml + '\ntimezone: Europe/Berlin\n', file), /"timezone" is only for platform web/);
});

test('run result records locale and timezone, and a change gives a new spec hash', async (t) => {
  const cwd = tmpDir();
  t.mock.method(PageDriver.prototype, 'init', async () => {});
  t.mock.method(PageDriver.prototype, 'close', async () => {});
  const file = path.join(cwd, 'tests', 'loc.yaml');
  const de = parseSpec(specText('locale: de-DE\ntimezone: Europe/Berlin\n'), file);
  const runDe = await runSpec(de, { cwd });
  assert.equal(runDe.locale, 'de-DE');
  assert.equal(runDe.timezone, 'Europe/Berlin');

  const fr = await runSpec(parseSpec(specText('locale: fr-FR\ntimezone: Europe/Berlin\n'), file), { cwd });
  assert.equal(fr.locale, 'fr-FR');
  assert.notEqual(fr.specHash, runDe.specHash);

  // A run override wins over the test setting and also changes the hash.
  const override = await runSpec(de, { cwd, locale: 'fr-FR' });
  assert.equal(override.locale, 'fr-FR');
  assert.equal(override.timezone, 'Europe/Berlin');
  assert.notEqual(override.specHash, runDe.specHash);
});

test('Playwright exports retain browser settings and reject fixed offsets', async () => {
  const { exportSpecToPlaywright } = await import('../dist/core/playwright-export.js');
  const file = path.join(tmpDir(), 'loc.yaml');
  const spec = parseSpec(specText('locale: de-DE\ntimezone: Europe/Berlin\n'), file);
  const exported = exportSpecToPlaywright(spec);
  assert.ok(exported.includes('locale: "de-DE"'));
  assert.ok(exported.includes('timezoneId: "Europe/Berlin"'));
  assert.throws(() => parseSpec(specText('timezone: "+05:30"\n'), file), /valid time zone/);
});
