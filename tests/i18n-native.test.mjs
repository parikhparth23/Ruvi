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
