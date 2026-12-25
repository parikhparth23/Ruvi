import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import { executeStep } from '../dist/core/runner.js';
import { parseStep } from '../dist/core/spec.js';
import { compareVisual } from '../dist/core/visual.js';
import { describeVisualChange } from '../dist/core/visual-note.js';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-vnote-'));
}

function pngBuffer(value) {
  const png = new PNG({ width: 2, height: 2 });
  png.data.fill(value);
  return PNG.sync.write(png);
}

test('describeVisualChange sends both images and returns a short note', async () => {
  const keys = ['MIDSCENE_MODEL_NAME', 'MIDSCENE_MODEL_API_KEY', 'MIDSCENE_MODEL_BASE_URL'];
  const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const originalFetch = globalThis.fetch;
  let body;
  process.env.MIDSCENE_MODEL_NAME = 'demo-vision';
  process.env.MIDSCENE_MODEL_API_KEY = 'demo-key';
  process.env.MIDSCENE_MODEL_BASE_URL = 'http://127.0.0.1:9/v1';
  globalThis.fetch = async (_url, init) => {
    body = JSON.parse(init.body);
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '  The pay button moved down and is blue now.  ' } }], usage: {} }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  try {
    const note = await describeVisualChange(pngBuffer(255), pngBuffer(0), { name: 'checkout', detail: '12% of pixels differ' });
    assert.equal(note, 'The pay button moved down and is blue now.');
    const user = body.messages[body.messages.length - 1];
    const images = user.content.filter((part) => part.type === 'image_url');
    assert.equal(images.length, 2);
    assert.match(user.content[0].text, /checkout/);
    assert.match(user.content[0].text, /12% of pixels differ/);
  } finally {
    globalThis.fetch = originalFetch;
    for (const k of keys) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
  }
});

test('a visual mismatch appends the AI note when the note hook is given', async () => {
  const cwd = tmpDir();
  const specFile = path.join(cwd, 'tests', 'v.yaml');
  const runDir = path.join(cwd, 'runs', 'r1');
  fs.mkdirSync(path.join(runDir, 'artifacts'), { recursive: true });
  const base = { spec: { file: specFile }, cwd, runDir, stepIndex: 1 };
  const created = compareVisual(base, 'home', 0.1, pngBuffer(255));
  assert.equal(created.status, 'baseline-created');

  const driver = { platform: 'web', visualScreenshot: async () => pngBuffer(0) };
  const visual = { spec: { file: specFile }, cwd, runDir, stepIndex: 1 };
  const step = parseStep({ visual: 'home' }, 0);
  const cache = { data: {}, useCache: false, dirty: false };

  await assert.rejects(
    executeStep(driver, step, cache, 'web', {
      visual,
      visualNote: async () => 'The button moved down.',
    }),
    (err) => /Visual mismatch/.test(err.message) && /What changed: The button moved down\./.test(err.message),
  );

  // Without the hook the step still fails, with no note.
  await assert.rejects(
    executeStep(driver, step, cache, 'web', { visual }),
    (err) => /Visual mismatch/.test(err.message) && !/What changed:/.test(err.message),
  );
});
