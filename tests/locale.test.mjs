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

test('locale and timezone are only allowed on web tests', () => {
  const cwd = tmpDir();
  const android = (key) => `platform: android\nname: App\nlocale: de-DE\nsteps:\n  - launch: com.example.app\n`;
  assert.throws(() => parseSpec(android('locale'), path.join(cwd, 'a.yaml')), /"locale" is only for platform web/);
  const tz = `platform: android\nname: App\ntimezone: Europe/Berlin\nsteps:\n  - launch: com.example.app\n`;
  assert.throws(() => parseSpec(tz, path.join(cwd, 'b.yaml')), /"timezone" is only for platform web/);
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
