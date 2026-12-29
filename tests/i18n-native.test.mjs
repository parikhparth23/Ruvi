import assert from 'node:assert/strict';
import test from 'node:test';
import { DeviceDriver } from '../dist/drivers/device.js';
import { nativeTreeText, parseAndroidUiXml, parseIosSource } from '../dist/core/a11y-native.js';
import { checkI18nText } from '../dist/core/i18n.js';
import { executeStep } from '../dist/core/runner.js';
import { parseStep } from '../dist/core/spec.js';

const emptyCache = () => ({ data: {}, useCache: false, dirty: false });

const ANDROID_XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="Checkout" resource-id="com.shop:id/title" class="android.widget.TextView" content-desc="" clickable="false" enabled="true" visible-to-user="true" bounds="[24,30][500,90]" />
  <node index="1" text="Pay now" resource-id="com.shop:id/pay" class="android.widget.Button" content-desc="" clickable="true" enabled="true" visible-to-user="true" bounds="[100,500][500,620]" />
</hierarchy>`;

const IOS_SOURCE = {
  value: {
    type: 'XCUIElementTypeApplication',
    label: 'Shop',
    children: [
      { type: 'XCUIElementTypeButton', label: 'Pay now', enabled: true },
      { type: 'XCUIElementTypeStaticText', label: 'Total', value: 'Total', enabled: true },
    ],
  },
};

test('native screen text runs i18n checks without document rules', () => {
  const androidText = nativeTreeText(parseAndroidUiXml(ANDROID_XML));
  assert.match(androidText, /Checkout/);
  assert.match(androidText, /Pay now/);
  const iosText = nativeTreeText(parseIosSource(IOS_SOURCE));
  assert.match(iosText, /Pay now/);
  assert.match(iosText, /Total/);

  const ok = checkI18nText({
    locale: 'de-DE',
    text: 'Bestellung 31.12.2026 Summe 1.234,5 Preis 1.234,50 €',
    date: '2026-12-31',
    number: 1234.5,
    currency: { amount: 1234.5, code: 'EUR' },
  });
  assert.deepEqual(ok, []);
  assert.deepEqual(checkI18nText({ text: 'checkout.form.title Pay 5 {{amount}}' }).map((i) => i.rule), ['untranslated']);
  assert.deepEqual(checkI18nText({ text: 'Çĥéçķöûţ', pseudo: true }), []);
  assert.deepEqual(checkI18nText({ text: 'Checkout', pseudo: true }).map((i) => i.rule), ['pseudo-locale']);
});

test('Android decodes visible attributes once and excludes hidden descendants', () => {
  const xml = `<hierarchy>
    <node visible-to-user="false"><node><node text="hidden.key.token" /></node></node>
    <node text="Fish &amp; Chips &lt;3 &amp;lt;" content-desc='1.234,50&#160;&#x20AC;' />
    <node text="&quot;Joe&apos;s&quot; > &#x1F44D;" />
  </hierarchy>`;
  const text = nativeTreeText(parseAndroidUiXml(xml));
  assert.equal(text, `Fish & Chips <3 &lt; 1.234,50 € "Joe's" > 👍`);
  assert.deepEqual(checkI18nText({ text, locale: 'de-DE', currency: { amount: 1234.5, code: 'EUR' } }), []);
});

test('Android reads a fresh dump for every audit, cleans up, and rejects missing screen content', async (t) => {
  const driver = new DeviceDriver('android');
  const dumps = [], reads = [], removed = [];
  let status = '', xml = ANDROID_XML;
  t.mock.method(driver, 'runAdb', async (...args) => {
    if (args[1] === 'uiautomator') { dumps.push(args.at(-1)); return status; }
    if (args[1] === 'cat') { reads.push(args.at(-1)); return xml; }
    if (args[1] === 'rm') { removed.push(args.at(-1)); return ''; }
    assert.fail('Unexpected adb command');
  });
  assert.deepEqual(await driver.i18nAudit({}), []);
  xml = '<hierarchy><node text="Pay now" />';
  await assert.rejects(driver.i18nAudit({}), /complete screen tree/);
  xml = '<hierarchy><node text=" " /></hierarchy>';
  await assert.rejects(driver.i18nAudit({}), /no visible text/);
  status = 'ERROR: could not get root node';
  await assert.rejects(driver.i18nAudit({}), /could not dump/);
  assert.equal(new Set(dumps).size, 4);
  assert.deepEqual(reads, dumps.slice(0, 3));
  assert.deepEqual(removed, dumps);
});

test('iOS checks only visible screen labels and rejects empty or metadata-only trees', async (t) => {
  const driver = new DeviceDriver('ios');
  const children = [
    { type: 'Other', isVisible: '0', children: [{ type: 'StaticText', label: 'hidden.key.token' }] },
    { type: 'Button', visible: false, label: 'hidden.key.token' },
    { type: 'Button', name: 'test.button.id', rawIdentifier: 'test.button.id' },
  ];
  const tree = { value: { type: 'Application', label: 'Shop', children } };
  t.mock.method(globalThis, 'fetch', async () => Response.json(tree));
  await assert.rejects(driver.i18nAudit({}), /no visible text/);
  children.push({ type: 'StaticText', label: 'Pay now' });
  assert.deepEqual(await driver.i18nAudit({}), []);
  children.push({ type: 'StaticText', label: 'checkout.form.title' });
  assert.deepEqual((await driver.i18nAudit({})).map(i => i.rule), ['untranslated']);
  tree.value = null;
  await assert.rejects(driver.i18nAudit({}), /screen tree is empty/);
});

test('i18n step runs on android and ios drivers and rejects native desktop', async () => {
  const seen = [];
  const driver = {
    platform: 'android',
    async i18nAudit(request) {
      seen.push(request);
      return [];
    },
  };
  const ok = await executeStep(driver, parseStep({ i18n: { locale: 'de-DE' } }, 0), emptyCache(), 'android');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].locale, 'de-DE');
  assert.match(ok.detail, /no i18n issues found \(de-DE\)/);

  const desktop = new DeviceDriver('desktop');
  await assert.rejects(desktop.i18nAudit({ locale: 'de-DE' }), /not supported on native desktop/);
});
