import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { checkI18nText, expectedDirection, isRtlLocale, looksPseudoLocalized } from '../dist/core/i18n.js';
import { executeStep } from '../dist/core/runner.js';
import { describeStep, parseStep, stepToYaml } from '../dist/core/spec.js';

const CLI = path.resolve('dist/cli.js');
const emptyCache = () => ({ data: {}, useCache: false, dirty: false });

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-rtl-'));
}

test('RTL locales get rtl direction; an explicit direction wins', () => {
  assert.equal(isRtlLocale('ar-SA'), true);
  assert.equal(isRtlLocale('he-IL'), true);
  assert.equal(isRtlLocale('fa-IR'), true);
  assert.equal(isRtlLocale('ur-PK'), true);
  assert.equal(isRtlLocale('de-DE'), false);
  assert.equal(isRtlLocale(undefined), false);
  assert.equal(expectedDirection({ locale: 'ar-SA' }), 'rtl');
  assert.equal(expectedDirection({ locale: 'en-US' }), 'ltr');
  assert.equal(expectedDirection({ locale: 'ar-SA', direction: 'ltr' }), 'ltr');
  assert.equal(expectedDirection({ direction: 'rtl' }), 'rtl');
  assert.equal(expectedDirection({}), undefined);
});

test('text-direction check finds missing or wrong dir on RTL and LTR pages', () => {
  // RTL page with dir=rtl passes.
  assert.deepEqual(
    checkI18nText({ locale: 'ar-SA', lang: 'ar', dir: 'rtl', text: 'مرحبا بكم في المتجر' }),
    [],
  );
  // RTL locale without dir (defaults to ltr) fails.
  const noDir = checkI18nText({ locale: 'ar-SA', lang: 'ar', dir: '', text: 'مرحبا' });
  assert.deepEqual(noDir.map((i) => i.rule), ['text-direction']);
  assert.match(noDir[0].message, /"ltr".*"rtl"/);
  // LTR locale on an rtl page fails.
  const wrong = checkI18nText({ locale: 'en-US', lang: 'en', dir: 'rtl', text: 'Hello' });
  assert.deepEqual(wrong.map((i) => i.rule), ['text-direction']);
  assert.match(wrong[0].message, /"rtl".*"ltr"/);
  // Explicit direction overrides the locale default.
  assert.deepEqual(
    checkI18nText({ locale: 'en-US', lang: 'en', dir: 'rtl', text: 'Hello', direction: 'rtl' }),
    [],
  );
  // Hebrew locale with dir=rtl passes; no text-direction issue without a locale or direction.
  assert.deepEqual(checkI18nText({ locale: 'he-IL', lang: 'he', dir: 'rtl', text: 'שלום' }), []);
  assert.deepEqual(checkI18nText({ lang: 'he', dir: 'rtl', text: 'שלום' }), []);
});

test('pseudo-locale check accepts accented pseudo text and bracket markers', () => {
  assert.equal(looksPseudoLocalized('Çĥéçķöûţ'), true);
  assert.equal(looksPseudoLocalized('[!! Hello world !!]'), true);
  assert.equal(looksPseudoLocalized('Hello world'), false);
  assert.equal(looksPseudoLocalized('Cafe'), false);

  const plain = checkI18nText({ text: 'Checkout and pay now', pseudo: true });
  assert.deepEqual(plain.map((i) => i.rule), ['pseudo-locale']);
  assert.match(plain[0].message, /No pseudo-localized text/);
  assert.deepEqual(checkI18nText({ text: 'Çĥéçķöûţ and pay now', pseudo: true }), []);
  assert.deepEqual(checkI18nText({ text: '[!! Checkout !!] buy', pseudo: true }), []);
  // Off by default.
  assert.deepEqual(checkI18nText({ text: 'Checkout and pay now' }), []);
});

test('i18n step parses direction and pseudo and writes them back', () => {
  const step = parseStep({ i18n: { locale: 'ar-SA', direction: 'ltr', pseudo: true } }, 0);
  assert.equal(step.direction, 'ltr');
  assert.equal(step.pseudo, true);
  assert.deepEqual(stepToYaml(step), { i18n: { locale: 'ar-SA', direction: 'ltr', pseudo: true } });
  assert.match(describeStep(step), /pseudo-locale text/);
  assert.match(describeStep(step), /direction ltr/);
  assert.throws(() => parseStep({ i18n: { direction: 'up' } }, 0), /direction/);
  assert.throws(() => parseStep({ i18n: { pseudo: 'yes' } }, 0), /pseudo/);
});

test('i18n step sends direction and pseudo to the driver', async () => {
  const calls = [];
  const driver = {
    platform: 'web',
    async i18nAudit(req) {
      calls.push(req);
      return [];
    },
  };
  const step = parseStep({ i18n: { locale: 'he-IL', pseudo: true } }, 0);
  const out = await executeStep(driver, step, emptyCache(), 'web');
  assert.match(out.detail, /no i18n issues found \(he-IL\)/);
  assert.equal(calls[0].pseudo, true);
  assert.equal(calls[0].locale, 'he-IL');
  const withDir = parseStep({ i18n: { direction: 'rtl', untranslated: false } }, 0);
  await executeStep(driver, withDir, emptyCache(), 'web');
  assert.equal(calls[1].direction, 'rtl');
  assert.equal(calls[1].pseudo, undefined);
});

test('ruvi run --locales runs a web test once per locale with a different fingerprint', () => {
  const cwd = tmpDir();
  fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'tests', 'loc.yaml'), 'platform: web\nname: Locale matrix\nsteps:\n  - wait: 1\n');
  const res = spawnSync(process.execPath, [CLI, 'run', 'tests/loc.yaml', '--dry-run', '--json', '--locales', 'de-DE,ar-SA,he-IL,en-XA'], {
    cwd,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const results = JSON.parse(res.stdout);
  assert.equal(results.length, 4);
  assert.deepEqual(results.map((r) => r.locale), ['de-DE', 'ar-SA', 'he-IL', 'en-XA']);
  assert.equal(new Set(results.map((r) => r.specHash)).size, 4);
  assert.ok(results.every((r) => r.status === 'passed' && r.dryRun));
});

test('--locales rejects bad locale names, non-web tests, and --locale together', () => {
  const cwd = tmpDir();
  fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'tests', 'web.yaml'), 'platform: web\nname: Web\nsteps:\n  - wait: 1\n');
  fs.writeFileSync(path.join(cwd, 'tests', 'android.yaml'), 'platform: android\nname: App\nsteps:\n  - launch: com.example.app\n');
  const run = (args) => spawnSync(process.execPath, [CLI, 'run', ...args], { cwd, encoding: 'utf8' });
  assert.match(run(['tests/web.yaml', '--dry-run', '--locales', 'not a locale']).stderr, /not a valid locale/);
  assert.match(run(['tests/web.yaml', '--dry-run', '--locale', 'de-DE', '--locales', 'fr-FR']).stderr, /not both/);
  assert.match(run(['tests/android.yaml', '--dry-run', '--locales', 'de-DE,ar-SA']).stderr, /only supported for web tests/);
});
