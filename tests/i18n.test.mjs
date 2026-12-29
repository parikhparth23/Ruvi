import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { checkI18nText } from '../dist/core/i18n.js';
import { executeStep } from '../dist/core/runner.js';
import { describeStep, parseStep, stepToYaml, stepsForPlatform } from '../dist/core/spec.js';

const CLI = path.resolve('dist/cli.js');
const emptyCache = () => ({ data: {}, useCache: false, dirty: false });

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-i18n-'));
}

test('i18n step parses forms, rejects bad fields, and round-trips to YAML', () => {
  assert.deepEqual(parseStep({ i18n: 'de-DE' }, 0), { kind: 'i18n', locale: 'de-DE' });
  assert.deepEqual(parseStep({ i18n: {} }, 0), { kind: 'i18n' });
  const step = parseStep(
    {
      i18n: {
        locale: 'de-de',
        untranslated: true,
        date: '2026-12-31',
        dateStyle: 'long',
        number: 1234.5,
        currency: { amount: 1234.5, code: 'eur' },
        ignore: ['demo.app'],
      },
    },
    0,
  );
  assert.equal(step.locale, 'de-DE');
  assert.equal(step.currency.code, 'EUR');
  assert.deepEqual(step.ignore, ['demo.app']);
  assert.deepEqual(stepToYaml(step), {
    i18n: {
      locale: 'de-DE',
      untranslated: true,
      date: '2026-12-31',
      dateStyle: 'long',
      number: 1234.5,
      currency: { amount: 1234.5, code: 'EUR' },
      ignore: ['demo.app'],
    },
  });
  assert.deepEqual(stepToYaml(parseStep({ i18n: 'fr-FR' }, 0)), { i18n: 'fr-FR' });
  assert.deepEqual(stepToYaml(parseStep({ i18n: {} }, 0)), { i18n: {} });
  assert.match(describeStep(step), /internationalization check \(locale de-DE, date 2026-12-31, number 1234\.5, currency 1234\.5 EUR\)/);
  assert.throws(() => parseStep({ i18n: { locale: 'not a locale' } }, 0), /not a valid locale/);
  assert.throws(() => parseStep({ i18n: { date: 'yesterday' } }, 0), /ISO date/);
  assert.throws(() => parseStep({ i18n: { number: 'ten' } }, 0), /needs a number/);
  assert.throws(() => parseStep({ i18n: { currency: { amount: 1, code: 'eu' } } }, 0), /3-letter currency code/);
  assert.throws(() => parseStep({ i18n: { dateStyle: 'tiny' } }, 0), /dateStyle/);
  assert.throws(() => parseStep({ i18n: { timeoutMs: 1 } }, 0), /unknown field/);
  assert.ok(!stepsForPlatform('web').includes('i18n'));
});

test('checkI18nText passes correct de-DE language, date, number and currency formats', () => {
  const text = 'Bestellung Datum 31.12.2026 Summe 1.234,5 Stück Preis 1.234,50 €';
  const issues = checkI18nText({
    locale: 'de-DE',
    lang: 'de-DE',
    text,
    date: '2026-12-31',
    number: 1234.5,
    currency: { amount: 1234.5, code: 'EUR' },
  });
  assert.deepEqual(issues, []);
  // en-US formats pass for en-US.
  const us = checkI18nText({
    locale: 'en-US',
    lang: 'en',
    text: 'Date Dec 31, 2026 total 1,234.5 price $1,234.50',
    date: '2026-12-31',
    number: 1234.5,
    currency: { amount: 1234.5, code: 'USD' },
  });
  assert.deepEqual(us, []);
});

test('number checks accept localized trailing fractional zeros without rounding or matching prefixes', () => {
  for (const [locale, number, text] of [
    ['en-US', 1234.5, '1,234.50'],
    ['en-US', 1234, 'Total 1,234.00.'],
    ['en-US', -1234.5, '-1,234.500'],
    ['de-DE', 1234.5, 'Preis 1.234,50 €'],
    ['fr-FR', 1234.5, '1\u202f234,50 €'],
    ['ar-EG-u-nu-arab', 1234.5, '١٬٢٣٤٫٥٠'],
  ]) {
    assert.deepEqual(checkI18nText({ locale, number, text }), [], text);
  }
  for (const text of ['1,234.501', '1,234.59', '11,234.50', '1.234,50', '-1,234.50', '-$1,234.50']) {
    assert.equal(checkI18nText({ locale: 'en-US', number: 1234.5, text })[0]?.rule, 'number-format', text);
  }
});

test('numbers and currency respect grouping boundaries, signs and currency precision', () => {
  const fr = { locale: 'fr-FR', text: '1\u202f234,50 €' };
  assert.deepEqual(checkI18nText({ ...fr, number: 1234.5, currency: { amount: 1234.5, code: 'EUR' } }), []);
  const partial = checkI18nText({ ...fr, number: 234.5, currency: { amount: 234.5, code: 'EUR' } });
  assert.deepEqual(partial.map(i => i.rule), ['number-format', 'currency-format']);
  assert.equal(checkI18nText({ ...fr, number: 1 })[0]?.rule, 'number-format');
  assert.deepEqual(checkI18nText({
    locale: 'de-DE', text: '31.12.2026 123,45 €', date: '2026-12-31',
    number: 123.45, currency: { amount: 123.45, code: 'EUR' },
  }), []);
  const us = { locale: 'en-US', currency: { amount: 1234.5, code: 'USD' } };
  assert.deepEqual(checkI18nText({ ...us, text: '$1,234.50' }), []);
  for (const text of ['-$1,234.50', '$1,234.501', '$1,234.5', '$1,234.51']) {
    assert.equal(checkI18nText({ ...us, text })[0]?.rule, 'currency-format', text);
  }
});

test('checkI18nText finds wrong language, wrong formats and untranslated tokens', () => {
  const issues = checkI18nText({
    locale: 'de-DE',
    lang: 'en-US',
    text: 'Date 12/31/2026 total 1,234.5 price $1,234.50 key checkout.form.title raw {{name}} percent %s',
    date: '2026-12-31',
    number: 1234.5,
    currency: { amount: 1234.5, code: 'EUR' },
  });
  const rules = issues.map((i) => i.rule);
  assert.ok(rules.includes('html-lang'));
  assert.ok(rules.includes('date-format'));
  assert.ok(rules.includes('number-format'));
  assert.ok(rules.includes('currency-format'));
  assert.ok(rules.includes('untranslated'));
  const untranslated = issues.find((i) => i.rule === 'untranslated');
  assert.match(untranslated.message, /checkout\.form\.title/);
  assert.match(untranslated.message, /\{\{name\}\}/);
  assert.match(untranslated.message, /%s/);

  // Missing lang is reported when a locale is set.
  const noLang = checkI18nText({ locale: 'de-DE', lang: '', text: 'Hallo Welt' });
  assert.deepEqual(noLang.map((i) => i.rule), ['html-lang']);

  // Without locale, only the untranslated scan runs. A single-dot token
  // without an underscore is ignored (it looks too much like a domain name),
  // so the scan stays careful: checkout.form.title and cart_item.count match.
  const plain = checkI18nText({ text: 'cart_item.count checkout.form.title' });
  assert.deepEqual(plain.map((i) => i.rule), ['untranslated']);
  assert.match(plain[0].message, /cart_item\.count/);
  assert.deepEqual(checkI18nText({ text: 'common.save cart_item_count plain words' }).map((i) => i.rule), []);
});

test('untranslated scan skips domains, file names, versions and ignored text', () => {
  const text = 'Visit example.com or docs.ruvi.dev, open report.html, version 1.2.3, email ada@example.com, key checkout.form.title, ignored demo.key';
  const issues = checkI18nText({ text, ignore: ['demo.key'] });
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /checkout\.form\.title/);
  assert.doesNotMatch(issues[0].message, /example\.com|ruvi\.dev|report\.html|1\.2\.3|demo\.key/);
  // untranslated: false turns the scan off.
  assert.deepEqual(checkI18nText({ text: 'checkout.form.title {{x}}', untranslated: false }), []);
});

test('i18n step calls the driver with the test locale and fails on issues', async () => {
  const calls = [];
  const driver = {
    platform: 'web',
    async i18nAudit(req) {
      calls.push(req);
      return [{ rule: 'currency-format', severity: 'medium', message: 'Amount 1234.5 EUR is not shown in a de-DE format.' }];
    },
  };
  const step = parseStep({ i18n: { currency: { amount: 1234.5, code: 'EUR' } } }, 0);
  await assert.rejects(
    executeStep(driver, step, emptyCache(), 'web', { locale: 'de-DE' }),
    (err) => /Internationalization check found 1 issue/.test(err.message) && /currency-format/.test(err.message),
  );
  assert.equal(calls[0].locale, 'de-DE');
  assert.deepEqual(calls[0].currency, { amount: 1234.5, code: 'EUR' });

  // The step locale wins over the test locale.
  const withLocale = parseStep({ i18n: { locale: 'fr-FR', number: 1234.5 } }, 0);
  await assert.rejects(executeStep(driver, withLocale, emptyCache(), 'web', { locale: 'de-DE' }), /currency-format/);
  assert.equal(calls[1].locale, 'fr-FR');

  const clean = { platform: 'web', async i18nAudit() { return []; } };
  const ok = await executeStep(clean, parseStep({ i18n: 'de-DE' }, 0), emptyCache(), 'web');
  assert.match(ok.detail, /no i18n issues found \(de-DE\)/);

  const dry = await executeStep(driver, step, emptyCache(), 'web', { dryRun: true });
  assert.match(dry.detail, /simulated internationalization check/);
  assert.equal(calls.length, 2);
});

test('i18n step needs a locale for format checks and a supported platform', async () => {
  const driver = { platform: 'web', async i18nAudit() { return []; } };
  const formatStep = parseStep({ i18n: { date: '2026-12-31' } }, 0);
  await assert.rejects(executeStep(driver, formatStep, emptyCache(), 'web'), /needs a locale/);
  // The untranslated scan alone does not need a locale.
  const scanStep = parseStep({ i18n: {} }, 0);
  const res = await executeStep(driver, scanStep, emptyCache(), 'web');
  assert.match(res.detail, /no i18n issues found/);
  await assert.rejects(
    executeStep({ platform: 'desktop' }, scanStep, emptyCache(), 'desktop'),
    /not supported on native desktop/,
  );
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

test('i18n step runs against a real page with locale from the test', async (t) => {
  const good = `<!doctype html><html lang="de-DE"><head><meta charset="utf-8"><title>Shop</title></head><body style="background:#fff;color:#111"><main><h1>Bestellung</h1><p>Datum 31.12.2026, Summe 1.234,50 €</p></main></body></html>`;
  const bad = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shop</title></head><body style="background:#fff;color:#111"><main><h1>Order</h1><p>checkout.form.title {{total}} 12/31/2026</p></main></body></html>`;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const body = url.pathname === '/good.html' ? good : url.pathname === '/bad.html' ? bad : '';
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
    [
      'platform: web',
      'name: i18n good',
      'locale: de-DE',
      'timeoutMs: 5000',
      'target:',
      `  url: ${base}/good.html`,
      'steps:',
      '  - i18n: { date: "2026-12-31", number: 1234.5, currency: { amount: 1234.5, code: EUR } }',
    ].join('\n'),
  );
  const goodRun = await runCli(cwd, ['run', 'tests/good.yaml', '--json']);
  assert.equal(goodRun.status, 0, goodRun.stdout + goodRun.stderr);
  assert.match(JSON.parse(goodRun.stdout).steps[0].detail, /no i18n issues found \(de-DE\)/);

  fs.writeFileSync(
    path.join(cwd, 'tests', 'bad.yaml'),
    [
      'platform: web',
      'name: i18n bad',
      'locale: de-DE',
      'timeoutMs: 5000',
      'target:',
      `  url: ${base}/bad.html`,
      'steps:',
      '  - i18n: { date: "2026-12-31" }',
    ].join('\n'),
  );
  const badRun = await runCli(cwd, ['run', 'tests/bad.yaml', '--json']);
  assert.equal(badRun.status, 1, badRun.stdout + badRun.stderr);
  const error = JSON.parse(badRun.stdout).steps[0].error;
  assert.match(error, /Internationalization check found/);
  assert.match(error, /html-lang/);
  assert.match(error, /untranslated/);
  assert.match(error, /date-format/);
});

test('format checks require complete values and real calendar dates', () => {
  for (const date of ['2026-02-29', '2026-04-31', '12/31/2026']) {
    assert.throws(() => parseStep({ i18n: { date } }, 0), /ISO date/);
  }
  for (const text of ['112.50', '12.50', '-12', '1,012', '12,000']) {
    assert.equal(checkI18nText({ text, locale: 'en-US', number: 12 })[0]?.rule, 'number-format', text);
  }
  assert.deepEqual(checkI18nText({ text: '112 items, 12 left.', locale: 'en-US', number: 12 }), []);
  assert.equal(checkI18nText({ text: '1.235', locale: 'en-US', number: 1.2345 })[0]?.rule, 'number-format');
  assert.equal(checkI18nText({ text: '112,50 €', locale: 'de-DE', currency: { amount: 12.5, code: 'EUR' } })[0]?.rule, 'currency-format');
  assert.equal(checkI18nText({ text: '12/31/2026', locale: 'en-US', date: '2026-12-31', dateStyle: 'long' })[0]?.rule, 'date-format');
});
