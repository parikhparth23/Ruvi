import assert from 'node:assert/strict';
import test from 'node:test';
import { executeStep } from '../dist/core/runner.js';
import { describeStep, parseStep, stepToYaml } from '../dist/core/spec.js';

const emptyCache = () => ({ data: {}, useCache: false, dirty: false });

test('network step parses offline, reset, and object forms', () => {
  assert.deepEqual(parseStep({ network: 'offline' }, 0), { kind: 'network', offline: true });
  assert.deepEqual(parseStep({ network: 'reset' }, 0), { kind: 'network' });
  assert.deepEqual(parseStep({ network: 'online' }, 0), { kind: 'network' });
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
  assert.deepEqual(seen[2], {});
  assert.equal(resetOut.detail, 'network conditions reset');

  const dry = await executeStep(driver, limited, emptyCache(), 'web', { dryRun: true });
  assert.match(dry.detail, /simulated network conditions/);
  assert.equal(seen.length, 3);
});

test('network step gives a clear error on a platform without network support', async () => {
  const driver = { platform: 'android' };
  await assert.rejects(
    executeStep(driver, parseStep({ network: 'offline' }, 0), emptyCache(), 'android'),
    /"network" step is not supported on "android"/,
  );
});
