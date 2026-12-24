// Run from the repository root after building RUVI and installing all four
// Midscene adapters. Missing adapters must fail this suite.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const checkout = process.cwd();
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-adapters-'));
const originalEnv = { ...process.env };
const originalFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = originalFetch;
  process.chdir(checkout);
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, originalEnv);
  fs.rmSync(scratch, { recursive: true, force: true });
});
process.chdir(scratch);
const env = {
  PATH: originalEnv.PATH ?? '',
  HOME: scratch,
  USERPROFILE: scratch,
  TMPDIR: scratch, TMP: scratch, TEMP: scratch,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: path.join(scratch, 'no-gitconfig'),
};
for (const key of ['SystemRoot', 'WINDIR', 'PATHEXT', 'LANG']) {
  if (originalEnv[key]) env[key] = originalEnv[key];
}
for (const key of Object.keys(process.env)) delete process.env[key];
Object.assign(process.env, env);
globalThis.fetch = async () => { throw new Error('This test suite runs offline.'); };

const requireFromCheckout = createRequire(import.meta.url);
const { executeStep } = await import('../../dist/core/runner.js');
const { parseStep } = await import('../../dist/core/spec.js');
const { PageDriver } = await import('../../dist/drivers/page.js');
const { DeviceDriver } = await import('../../dist/drivers/device.js');
const { aiStatus } = await import('../../dist/core/ai.js');

test('Midscene exposes the named entry points used by each driver', async () => {
  for (const [sdk, entry] of [
    ['@midscene/web/playwright', 'PlaywrightAgent'],
    ['@midscene/android', 'agentFromAdbDevice'],
    ['@midscene/ios', 'agentFromWebDriverAgent'],
    ['@midscene/computer', 'agentForComputer'],
  ]) {
    const adapter = await import(sdk);
    assert.equal(typeof adapter[entry], 'function', sdk + ' must export ' + entry);
  }
});

for (const platform of ['web', 'android']) {
  test(platform + ' passes the correct field and value to Midscene input', async () => {
    // Exercise the installed Midscene overload resolver without a model or device.
    const { Agent } = requireFromCheckout('@midscene/core/agent');
    const agent = Object.create(Agent.prototype);
    agent.withUserContext = (_action, options) => options;
    const actions = [];
    agent.callActionInActionSpace = async (action, options) => {
      actions.push([action, options.locate.prompt, options.value]);
    };
    const driver = platform === 'web' ? new PageDriver(platform) : new DeviceDriver(platform);
    driver.getAgent = async () => agent;
    driver.agent = agent;
    const step = parseStep({ input: { prompt: 'the coupon field', value: 'SAVE10' } }, 0);
    await executeStep(driver, step, { useCache: false, data: {}, dirty: false }, platform);
    assert.deepEqual(actions, [['Input', 'the coupon field', 'SAVE10']]);
  });
}

// Use the exact installed SDK constructors and replace only their physical
// device interfaces. No agent factory, browser, device or model is started.
for (const [platform, sdk, agentType] of [
  ['android', '@midscene/android', 'AndroidAgent'],
  ['ios', '@midscene/ios', 'IOSAgent'],
  ['desktop', '@midscene/computer', 'ComputerAgent'],
]) {
  test(`${platform} report receives the screenshot returned by Midscene`, async () => {
    const Agent = requireFromCheckout(sdk)[agentType];
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3isAAAAASUVORK5CYII=', 'base64');
    const device = {
      actionSpace: () => [],
      setAppNameMapping() {},
      screenshotBase64: async () => bytes.toString('base64'),
    };
    const driver = new DeviceDriver(platform);
    driver.agent = new Agent(device, { generateReport: false });
    try {
      const captured = await driver.screenshot();
      assert.ok(Buffer.isBuffer(captured), 'DeviceDriver must return the available screenshot');
      assert.deepEqual(captured, bytes);
    } finally {
      await driver.close();
    }
  });
}

test('When RUVI accepts the documented openai family, Midscene must accept it too', async (t) => {
  const { ModelConfigManager } = requireFromCheckout('@midscene/shared/env');
  const env = process.env;
  process.env = {
    ...env,
    MIDSCENE_MODEL_FAMILY: 'openai',
    MIDSCENE_MODEL_NAME: 'example-vision',
    MIDSCENE_MODEL_API_KEY: 'test-placeholder',
    MIDSCENE_MODEL_BASE_URL: 'https://model.example.invalid/v1',
  };
  t.after(() => { process.env = env; });
  const status = await aiStatus();
  if (!status.configured) return;
  const model = new ModelConfigManager({ ...process.env, MIDSCENE_MODEL_FAMILY: status.family });
  assert.doesNotThrow(() => model.throwErrorIfNonVLModel());
});
