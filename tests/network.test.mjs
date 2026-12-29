import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { executeStep } from '../dist/core/runner.js';
import { describeStep, parseStep, stepToYaml } from '../dist/core/spec.js';

const emptyCache = () => ({ data: {}, useCache: false, dirty: false });

test('network step parses offline, reset, and object forms', () => {
  assert.deepEqual(parseStep({ network: 'offline' }, 0), { kind: 'network', preset: 'offline', offline: true });
  assert.deepEqual(parseStep({ network: 'reset' }, 0), { kind: 'network' });
  assert.deepEqual(parseStep({ network: 'online' }, 0), { kind: 'network' });
  assert.deepEqual(parseStep({ network: 'ONLINE' }, 0), { kind: 'network' });
  assert.deepEqual(parseStep({ network: {} }, 0), { kind: 'network' });
  assert.deepEqual(
    parseStep({ network: { offline: false, latencyMs: 400, downloadKbps: 500, uploadKbps: 250 } }, 0),
    { kind: 'network', offline: false, latencyMs: 400, downloadKbps: 500, uploadKbps: 250 },
  );
  assert.throws(() => parseStep({ network: 'slow' }, 0), /network/);
  assert.throws(() => parseStep({ network: { latencyMs: -1 } }, 0), /latencyMs/);
  assert.throws(() => parseStep({ network: { downloadKbps: 0 } }, 0), /downloadKbps/);
  assert.throws(() => parseStep({ network: { offline: 'yes' } }, 0), /offline/);
  assert.throws(() => parseStep({ network: { timeoutMs: 10 } }, 0), /unknown field/);
});

test('network step writes back to YAML and describes itself', () => {
  assert.deepEqual(stepToYaml(parseStep({ network: 'offline' }, 0)), { network: 'offline' });
  assert.deepEqual(stepToYaml(parseStep({ network: {} }, 0)), { network: 'reset' });
  const limited = parseStep({ network: { latencyMs: 400, downloadKbps: 500 } }, 0);
  assert.deepEqual(stepToYaml(limited), { network: { latencyMs: 400, downloadKbps: 500 } });
  assert.match(describeStep(limited), /latency 400ms.*download 500 kbps/);
  assert.match(describeStep(parseStep({ network: 'offline' }, 0)), /offline/);
  assert.match(describeStep(parseStep({ network: {} }, 0)), /reset/);
});

test('network step sends conditions to the driver and simulates in a dry run', async () => {
  const seen = [];
  const driver = { platform: 'web', async network(conditions) { seen.push(conditions); } };
  const limited = parseStep({ network: { offline: false, latencyMs: 400, downloadKbps: 500, uploadKbps: 250 } }, 0);
  const out = await executeStep(driver, limited, emptyCache(), 'web');
  assert.deepEqual(seen, [{ offline: false, latencyMs: 400, downloadKbps: 500, uploadKbps: 250 }]);
  assert.match(out.detail, /network: online, latency 400ms, download 500 kbps, upload 250 kbps/);

  const offline = parseStep({ network: 'offline' }, 0);
  await executeStep(driver, offline, emptyCache(), 'web');
  assert.deepEqual(seen[1], { offline: true });

  const reset = parseStep({ network: 'reset' }, 0);
  const resetOut = await executeStep(driver, reset, emptyCache(), 'web');
  assert.equal(resetOut.detail, 'network conditions reset');
  assert.deepEqual(seen[2], {});
  assert.equal(resetOut.detail, 'network conditions reset');

  const dry = await executeStep(driver, limited, emptyCache(), 'web', { dryRun: true });
  assert.match(dry.detail, /simulated network conditions/);
  assert.equal(seen.length, 3);
});

test('network step parses 5g, 4g, 3g, 2g, slow-3g, offline and airplane presets', () => {
  assert.deepEqual(parseStep({ network: '5g' }, 0), { kind: 'network', preset: '5g', latencyMs: 10, downloadKbps: 20000, uploadKbps: 10000 });
  assert.deepEqual(parseStep({ network: '4g' }, 0), { kind: 'network', preset: '4g', latencyMs: 50, downloadKbps: 10000, uploadKbps: 5000 });
  assert.deepEqual(parseStep({ network: 'fast-wifi' }, 0), { kind: 'network', preset: 'fast-wifi', latencyMs: 10, downloadKbps: 30000, uploadKbps: 15000 });
  assert.deepEqual(parseStep({ network: '3g' }, 0), { kind: 'network', preset: '3g', latencyMs: 100, downloadKbps: 1600, uploadKbps: 750 });
  assert.deepEqual(parseStep({ network: 'slow-wifi' }, 0), { kind: 'network', preset: 'slow-wifi', latencyMs: 200, downloadKbps: 1000, uploadKbps: 500 });
  assert.deepEqual(parseStep({ network: 'slow-3g' }, 0), { kind: 'network', preset: 'slow-3g', latencyMs: 400, downloadKbps: 400, uploadKbps: 400 });
  assert.deepEqual(parseStep({ network: '2g' }, 0), { kind: 'network', preset: '2g', latencyMs: 300, downloadKbps: 250, uploadKbps: 50 });
  assert.deepEqual(parseStep({ network: 'airplane' }, 0), { kind: 'network', preset: 'airplane', offline: true });
  assert.deepEqual(parseStep({ network: ' 4G ' }, 0), { kind: 'network', preset: '4g', latencyMs: 50, downloadKbps: 10000, uploadKbps: 5000 });

  // Object form accepts a preset plus overrides.
  assert.deepEqual(parseStep({ network: { preset: '4g', latencyMs: 150 } }, 0), {
    kind: 'network',
    preset: '4g',
    latencyMs: 150,
    downloadKbps: 10000,
    uploadKbps: 5000,
  });
  assert.deepEqual(parseStep({ network: { preset: '4g', offline: true } }, 0), {
    kind: 'network',
    preset: '4g',
    offline: true,
  });
  assert.deepEqual(parseStep({ network: { preset: '3g' } }, 0), {
    kind: 'network',
    preset: '3g',
    latencyMs: 100,
    downloadKbps: 1600,
    uploadKbps: 750,
  });
  assert.throws(() => parseStep({ network: 'lte' }, 0), /network.*preset/);
  assert.throws(() => parseStep({ network: { preset: 'lte' } }, 0), /network\.preset/);
});

test('network presets write back to YAML and describe themselves', () => {
  const g4 = parseStep({ network: '4g' }, 0);
  assert.deepEqual(stepToYaml(g4), { network: '4g' });
  assert.match(describeStep(g4), /network: 4g \(latency 50ms, download 10000 kbps, upload 5000 kbps\)/);

  const airplane = parseStep({ network: 'airplane' }, 0);
  assert.deepEqual(stepToYaml(airplane), { network: 'airplane' });
  assert.match(describeStep(airplane), /network: airplane \(no connection\)/);

  const tuned = parseStep({ network: { preset: '4g', latencyMs: 150 } }, 0);
  assert.deepEqual(stepToYaml(tuned), { network: { preset: '4g', latencyMs: 150 } });
  assert.match(describeStep(tuned), /network: 4g.*latency 150ms/);
});

test('network presets send resolved conditions to the driver', async () => {
  const seen = [];
  const driver = { platform: 'web', async network(conditions) { seen.push(conditions); } };
  const g3 = parseStep({ network: '3g' }, 0);
  const out = await executeStep(driver, g3, emptyCache(), 'web');
  assert.deepEqual(seen[0], { latencyMs: 100, downloadKbps: 1600, uploadKbps: 750 });
  assert.match(out.detail, /network: 3g \(latency 100ms, download 1600 kbps, upload 750 kbps\)/);

  const airplane = parseStep({ network: 'airplane' }, 0);
  const airOut = await executeStep(driver, airplane, emptyCache(), 'web');
  assert.deepEqual(seen[1], { offline: true });
  assert.match(airOut.detail, /network: airplane \(no connection\)/);
});

test('network step gives a clear error on a platform without network support', async () => {
  const driver = { platform: 'android' };
  await assert.rejects(
    executeStep(driver, parseStep({ network: 'offline' }, 0), emptyCache(), 'android'),
    /"network" step is not supported on "android"/,
  );
});

test('network transitions remove limits, change offline state and surface reset errors', async () => {
  const { PageDriver } = await import('../dist/drivers/page.js');
  const driver = new PageDriver('web');
  const offline = [];
  const limits = [];
  let disconnected = false;
  driver.ctx = { browser: 'chromium' };
  driver.page = {};
  driver.context = {
    async setOffline(value) { offline.push(value); },
    async newCDPSession() {
      return { async send(method, values) {
        if (disconnected) throw new Error('target closed');
        if (method === 'Network.emulateNetworkConditions') limits.push(values);
      } };
    },
  };
  await driver.network({ offline: true });
  await driver.network({ downloadKbps: 1000, uploadKbps: 250 });
  await driver.network({ offline: true });
  await driver.network({});
  assert.deepEqual(offline, [true, false, true, false]);
  assert.equal(limits[0].downloadThroughput, 125000);
  assert.equal(limits[0].uploadThroughput, 31250);
  assert.equal(limits[1].downloadThroughput, -1);
  await driver.network({ latencyMs: 50 });
  disconnected = true;
  await assert.rejects(driver.network({}), /target closed/);
});

test('Chromium can reconnect after offline, throttle, offline and reset', async t => {
  const { PageDriver } = await import('../dist/drivers/page.js');
  const driver = new PageDriver('web');
  t.after(() => driver.close());
  await driver.init({}, process.cwd(), { artifactsDir: process.cwd(), timeoutMs: 5000, onLog() {} });
  const online = () => driver.page.evaluate(() => navigator.onLine);
  for (const [conditions, expected] of [
    [{ offline: true }, false], [{ latencyMs: 40 }, true], [{ offline: true }, false], [{}, true],
  ]) {
    await driver.network(conditions);
    assert.equal(await online(), expected);
  }
});

test('offline, 4g and reset restore HTTP access in Chromium and new tabs', async t => {
  const { PageDriver } = await import('../dist/drivers/page.js');
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    res.end('online');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const driver = new PageDriver('web');
  t.after(async () => {
    await driver.close();
    await new Promise(resolve => server.close(resolve));
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  await driver.init({ url }, process.cwd(), { artifactsDir: process.cwd(), timeoutMs: 5000, onLog() {} });
  for (const mode of ['offline', '4g', 'reset']) {
    await executeStep(driver, parseStep({ network: mode }, 0), emptyCache(), 'web');
    const ok = await driver.page.evaluate(() =>
      fetch('/ping', { cache: 'no-store', signal: AbortSignal.timeout(5000) }).then(r => r.ok, () => false));
    assert.equal(ok, mode !== 'offline', mode);
  }
  // A page-level CDP override can hide an offline browser context on the original tab.
  const second = await driver.context.newPage();
  assert.equal((await second.goto(url, { timeout: 5000 })).status(), 200);
});
