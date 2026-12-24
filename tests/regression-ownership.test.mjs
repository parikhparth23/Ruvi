import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRegressionFromContext } from '../dist/core/regression.js';

async function siblings(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-ownership-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  async function save(id, force = false) {
    const result = await createRegressionFromContext(cwd, {
      explore: { id, platform: 'web', target: { url: 'cart.html' } },
      bug: { id: 'BUG-1', title: 'Cart validation' },
      steps: [{ kind: 'expectNotText', text: id === 'first' ? 'Error' : 'Tax' }],
    }, { run: false, profile: '', force });
    return path.join(cwd, result.file);
  }
  const a = await save('first');
  const b = await save('second');
  assert.notEqual(a, b);
  return { a, b, rebuild: () => save('first', true) };
}

test('force rebuilds a known edit in place when the sibling is intact', async t => {
  const { a, b, rebuild } = await siblings(t);
  const original = fs.readFileSync(a, 'utf8');
  const sibling = fs.readFileSync(b, 'utf8').replaceAll('\n', '\r\n');
  fs.writeFileSync(b, sibling);
  fs.appendFileSync(a, '  - expectText: Manual\n');
  assert.equal(await rebuild(), a);
  assert.equal(fs.readFileSync(a, 'utf8'), original);
  assert.equal(fs.readFileSync(b, 'utf8'), sibling);
});

test('force preserves both edited tests after a swap and reuses its replacement', async t => {
  const { a, b, rebuild } = await siblings(t);
  const original = fs.readFileSync(a, 'utf8');
  const first = original + '  - expectText: First\n';
  const second = fs.readFileSync(b, 'utf8') + '  - expectText: Second\n';
  fs.writeFileSync(a, second);
  fs.writeFileSync(b, first);
  const replacement = await rebuild();
  assert.notEqual(replacement, a);
  assert.notEqual(replacement, b);
  assert.equal(fs.readFileSync(replacement, 'utf8'), original);
  assert.equal(await rebuild(), replacement);
  assert.equal(fs.readFileSync(a, 'utf8'), second);
  assert.equal(fs.readFileSync(b, 'utf8'), first);
});
