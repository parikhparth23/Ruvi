import assert from 'node:assert/strict';
import test from 'node:test';
import { DeviceDriver } from '../dist/drivers/device.js';
import { auditNativeTree, filterNativeIssues, parseAndroidUiXml, parseIosSource } from '../dist/core/a11y-native.js';
import { normalizeA11yRules } from '../dist/core/a11y.js';
import { executeStep } from '../dist/core/runner.js';
import { parseStep } from '../dist/core/spec.js';

const emptyCache = () => ({ data: {}, useCache: false, dirty: false });

const ANDROID_XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="com.shop:id/toolbar" class="android.widget.FrameLayout" content-desc="" clickable="false" enabled="true" visible-to-user="true" bounds="[0,0][1080,120]">
    <node index="0" text="Checkout" resource-id="com.shop:id/title" class="android.widget.TextView" content-desc="" clickable="false" enabled="true" visible-to-user="true" bounds="[24,30][500,90]" />
  </node>
  <node index="1" text="" resource-id="com.shop:id/pay" class="android.widget.Button" content-desc="" clickable="true" enabled="true" visible-to-user="true" bounds="[100,200][160,240]" />
  <node index="2" text="" resource-id="com.shop:id/icon" class="android.widget.ImageButton" content-desc="" clickable="true" enabled="true" visible-to-user="true" bounds="[800,200][900,300]" />
  <node index="3" text="" resource-id="com.shop:id/dup" class="android.widget.TextView" content-desc="" clickable="false" enabled="true" visible-to-user="true" bounds="[0,400][100,430]" />
  <node index="4" text="Duplicate" resource-id="com.shop:id/dup" class="android.widget.TextView" content-desc="" clickable="false" enabled="true" visible-to-user="true" bounds="[0,440][100,470]" />
  <node index="5" text="Hidden" resource-id="com.shop:id/hidden" class="android.widget.Button" content-desc="" clickable="true" enabled="true" visible-to-user="false" bounds="[0,0][10,10]" />
  <node index="6" text="Pay now" resource-id="com.shop:id/pay2" class="android.widget.Button" content-desc="" clickable="true" enabled="true" visible-to-user="true" bounds="[100,500][500,620]" />
  <node index="7" text="" resource-id="com.shop:id/email" class="android.widget.EditText" content-desc="Email" clickable="true" enabled="true" visible-to-user="true" bounds="[40,700][600,780]" />
  <node index="8" text="Delete" resource-id="com.shop:id/del1" class="android.widget.Button" content-desc="" clickable="true" enabled="true" visible-to-user="true" bounds="[40,800][300,880]" />
  <node index="9" text="Delete" resource-id="com.shop:id/del2" class="android.widget.Button" content-desc="" clickable="true" enabled="true" visible-to-user="true" bounds="[40,900][300,980]" />
  <node index="10" text="Save" resource-id="com.shop:id/save" class="android.widget.Button" content-desc="Save" clickable="true" enabled="true" visible-to-user="true" bounds="[40,1000][300,1080]" />
  <node index="11" text="" resource-id="com.shop:id/over1" class="android.widget.FrameLayout" content-desc="" clickable="true" enabled="true" visible-to-user="true" bounds="[500,700][700,900]" />
  <node index="12" text="" resource-id="com.shop:id/over2" class="android.widget.FrameLayout" content-desc="" clickable="true" enabled="true" visible-to-user="true" bounds="[500,700][700,900]" />
</hierarchy>`;

const IOS_SOURCE = {
  value: {
    type: 'XCUIElementTypeApplication',
    label: 'Shop',
    rect: { x: 0, y: 0, width: 390, height: 844 },
    enabled: true,
    children: [
      {
        type: 'XCUIElementTypeButton',
        label: '',
        rect: { x: 20, y: 100, width: 30, height: 30 },
        enabled: true,
      },
      {
        type: 'XCUIElementTypeImage',
        label: '',
        rect: { x: 200, y: 100, width: 64, height: 64 },
        enabled: true,
        accessible: true,
      },
      {
        type: 'XCUIElementTypeButton',
        label: 'Pay now',
        rect: { x: 20, y: 300, width: 350, height: 50 },
        enabled: true,
      },
      {
        type: 'XCUIElementTypeStaticText',
        label: 'Total',
        rect: { x: 20, y: 400, width: 40, height: 20 },
        enabled: true,
      },
      {
        type: 'XCUIElementTypeStaticText',
        label: 'Subtotal',
        value: 'Subtotal',
        rect: { x: 20, y: 440, width: 80, height: 20 },
        enabled: true,
      },
      {
        type: 'XCUIElementTypeButton',
        label: 'Add',
        rect: { x: 20, y: 500, width: 100, height: 50 },
        enabled: true,
      },
      {
        type: 'XCUIElementTypeButton',
        label: 'Add',
        rect: { x: 20, y: 500, width: 100, height: 50 },
        enabled: true,
      },
    ],
  },
};

test('native accessibility rule names are accepted by the shared validator', () => {
  assert.deepEqual(normalizeA11yRules(['control-label', 'touch-target']), ['control-label', 'touch-target']);
  assert.deepEqual(
    normalizeA11yRules(['duplicate-label', 'duplicate-bounds', 'redundant-description', 'editable-content-desc']),
    ['duplicate-label', 'duplicate-bounds', 'redundant-description', 'editable-content-desc'],
  );
  assert.throws(() => normalizeA11yRules(['nope']), /Unknown accessibility rule/);
});

test('Android screen tree finds unlabeled controls, images, tiny targets and duplicate ids', () => {
  const nodes = parseAndroidUiXml(ANDROID_XML);
  // Hidden nodes are skipped.
  assert.equal(nodes.length, 13);
  const issues = auditNativeTree('android', nodes);
  const rules = issues.map((i) => i.rule);
  assert.ok(rules.includes('control-label'));
  assert.ok(rules.includes('image-alt'));
  assert.ok(rules.includes('touch-target'));
  assert.ok(rules.includes('duplicate-id'));
  assert.ok(rules.includes('editable-content-desc'));
  assert.ok(rules.includes('duplicate-label'));
  assert.ok(rules.includes('redundant-description'));
  assert.ok(rules.includes('duplicate-bounds'));
  assert.match(issues.find((i) => i.rule === 'editable-content-desc').message, /EditText uses a content description "Email"/);
  assert.match(issues.find((i) => i.rule === 'duplicate-label').message, /"Delete" is used by 2 controls/);
  assert.match(issues.find((i) => i.rule === 'duplicate-bounds').message, /2 clickable controls have the same area/);
  const labelIssue = issues.find((i) => i.rule === 'control-label');
  assert.match(labelIssue.message, /Button has no accessibility label/);
  assert.match(labelIssue.message, /com\.shop:id\/pay/);
  // The labeled "Pay now" button at 400x120 is not a touch-target issue.
  assert.ok(!issues.some((i) => i.rule === 'touch-target' && /Pay now/.test(i.message)));
  // Filtering keeps only asked rules.
  assert.deepEqual(filterNativeIssues(issues, ['duplicate-id']).map((i) => i.rule), ['duplicate-id']);
  assert.equal(filterNativeIssues(issues, undefined).length, issues.length);
});

test('iOS source tree finds unlabeled buttons and images and small targets', () => {
  const nodes = parseIosSource(IOS_SOURCE);
  assert.equal(nodes.length, 8);
  const issues = auditNativeTree('ios', nodes);
  const rules = issues.map((i) => i.rule);
  assert.ok(rules.includes('control-label'));
  assert.ok(rules.includes('image-alt'));
  assert.ok(rules.includes('touch-target'));
  assert.ok(rules.includes('duplicate-label'));
  assert.ok(rules.includes('duplicate-bounds'));
  assert.ok(!rules.includes('redundant-description'));
  assert.ok(!rules.includes('editable-content-desc'));
  assert.ok(!rules.includes('duplicate-id'));
  // The labeled 350x50 button is fine.
  assert.ok(!issues.some((i) => i.rule === 'touch-target' && /Pay now/.test(i.message)));
});

test('WDA static text can repeat its value without hiding a redundant control label', () => {
  const source = { value: { type: 'Application', children: [
    { type: 'StaticText', label: 'Preis 1.234,50 €', value: 'Preis 1.234,50 €', isVisible: '1' },
    { type: 'Button', label: 'Update order', isVisible: '1', children: [
      { type: 'StaticText', label: 'Update order', value: 'Update order', isVisible: '1' },
    ] },
    { type: 'Button', label: 'Next', value: 'Next', isVisible: '1' },
  ] } };
  const issues = auditNativeTree('ios', parseIosSource(source));
  assert.deepEqual(issues.map(issue => issue.rule), ['redundant-description']);
  assert.match(issues[0].message, /Next/);
});

test('the native issue limit counts only selected rules', () => {
  const nodes = Array.from({ length: 205 }, () => ({ role: 'Button' }));
  nodes.push({ role: 'Button', label: 'Save' }, { role: 'Button', label: 'Save' });
  assert.equal(auditNativeTree('ios', nodes).length, 200);
  const issues = auditNativeTree('ios', nodes, ['duplicate-label']);
  assert.deepEqual(issues.map(issue => issue.rule), ['duplicate-label']);
  assert.deepEqual(auditNativeTree('ios', nodes, []), []);
  assert.deepEqual(filterNativeIssues(issues, []), []);
});

test('iOS values and identifiers cannot supply missing labels, and hidden controls are skipped', async t => {
  const source = { value: { type: 'Application', children: [
    { type: 'Switch', isVisible: '1', label: '', name: 'pref_toggle', rawIdentifier: 'pref_toggle', value: '1' },
    { type: 'TextField', label: null, value: 'typed value' },
    { type: 'Button', isVisible: '0' },
    { type: 'Image', isAccessible: true, isEnabled: '1' },
    { type: 'StaticText', label: 'Title', enabled: true, hittable: false, rect: { x: 0, y: 0, width: 20, height: 10 } },
  ] } };
  t.mock.method(globalThis, 'fetch', async () => Response.json(source));
  const driver = new DeviceDriver('ios');
  const issues = await driver.a11yAudit();
  assert.deepEqual(issues.map(issue => issue.rule), ['control-label', 'control-label', 'image-alt']);
  assert.match(issues[0].message, /pref_toggle/);
  assert.deepEqual(await driver.a11yAudit({ rules: ['image-alt'], ignore: ['image-alt'] }), []);
});

test('Android ignores hidden descendants and decodes XML descriptions', () => {
  const nodes = parseAndroidUiXml(`<hierarchy>
    <node visible-to-user="false"><node class="android.widget.Button"/></node>
    <node class="android.widget.Button" content-desc="Save &amp; close"/>
  </hierarchy>`);
  assert.deepEqual(nodes.map(node => node.label), ['Save & close']);
});

test('Android checks 48dp using display density and gives overrides priority', async () => {
  const driver = new DeviceDriver('android');
  let density = 'Physical density: 160';
  driver.runAdb = async (...args) => {
    if (args.join(' ') === 'shell wm density') return density;
    if (args[0] === 'exec-out') return `<hierarchy>
      <node class="android.widget.Button" text="Save" bounds="[0,0][80,80]"/>
      <node class="android.widget.Button" text="Pay" bounds="[0,0][96,96]"/>
    </hierarchy>`;
    return '';
  };
  const audit = () => driver.a11yAudit({ rules: ['touch-target'] });
  assert.deepEqual(await audit(), []);
  density += '\nOverride density: 320';
  const issues = await audit();
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /Save.*40x40 dp.*48x48 dp/);
  density = 'Unknown density';
  await assert.rejects(audit(), /display density/);
});

test('Android audits use fresh dumps and clean up after errors or truncated XML', async () => {
  const driver = new DeviceDriver('android');
  const dumps = [];
  const reads = [];
  const removed = [];
  driver.runAdb = async (...args) => {
    const file = args.at(-1);
    if (args[1] === 'uiautomator') {
      dumps.push(file);
      if (dumps.length === 2) return 'ERROR: null root node';
      return '';
    }
    if (args[1] === 'cat') {
      reads.push(file);
      return dumps.length === 1 ? ANDROID_XML : ANDROID_XML.split('</hierarchy>')[0];
    }
    if (args[1] === 'rm') {
      removed.push(file);
      return '';
    }
    throw new Error('unexpected adb command');
  };
  const audit = () => driver.a11yAudit({ rules: ['duplicate-id'] });
  assert.equal((await audit()).length, 1);
  await assert.rejects(audit(), /could not dump/);
  await assert.rejects(audit(), /complete screen tree/);
  assert.equal(new Set(dumps).size, 3);
  assert.deepEqual(reads, [dumps[0], dumps[2]]);
  assert.deepEqual(removed, dumps);
});

test('android and ios a11y steps call the driver and fail with a clear list', async () => {
  const driver = {
    platform: 'android',
    async a11yAudit(options) {
      assert.deepEqual(options.rules, ['control-label']);
      return [{ rule: 'control-label', severity: 'high', selector: '', message: 'Button has no accessibility label or text.' }];
    },
  };
  const step = parseStep({ a11y: { rules: ['control-label'] } }, 0);
  await assert.rejects(
    executeStep(driver, step, emptyCache(), 'android'),
    (err) => /Accessibility check found 1 issue/.test(err.message) && /control-label/.test(err.message),
  );
  const clean = { platform: 'ios', async a11yAudit() { return []; } };
  const ok = await executeStep(clean, parseStep({ a11y: {} }, 0), emptyCache(), 'ios');
  assert.match(ok.detail, /no accessibility issues found/);
  const dry = await executeStep({ platform: 'ios' }, parseStep({ a11y: {} }, 0), emptyCache(), 'ios', { dryRun: true });
  assert.match(dry.detail, /simulated accessibility audit/);
});

test('native desktop returns a clear a11y limitation message', async () => {
  const driver = new DeviceDriver('desktop');
  await assert.rejects(driver.a11yAudit(), /not supported on native desktop/);
});
