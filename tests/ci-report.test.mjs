import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildPrComment } from '../dist/core/ci.js';
import { loadDotEnv } from '../dist/core/env.js';
import { initProject } from '../dist/core/init.js';
import { renderJunit } from '../dist/core/report.js';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ruvi-ci-'));
}

function fakeRun(overrides = {}) {
  return {
    id: 'r1',
    name: 'T',
    platform: 'web',
    file: 'tests/t.yaml',
    status: 'failed',
    dryRun: false,
    startedAt: '2026-01-01T00:00:00Z',
    endedAt: '2026-01-01T00:00:01Z',
    durationMs: 1000,
    steps: [],
    artifactsDir: '',
    ...overrides,
  };
}

test('JUnit XML strips ANSI escapes and control characters', () => {
  const run = fakeRun({
    steps: [
      {
        index: 1,
        step: { kind: 'click', selector: '#x' },
        title: 'click #x',
        status: 'failed',
        ms: 10,
        error: '\u001b[31mError:\u001b[0m \u0007boom',
      },
    ],
  });
  const xml = renderJunit([run]);
  assert.equal(xml.includes('\u001b'), false);
  assert.equal(xml.includes('\u0007'), false);
  assert.match(xml, /Error: boom/);
});

test('PR comment escapes page and model text', () => {
  const run = fakeRun({
    name: '<img src=x onerror=alert(1)>',
    steps: [
      {
        index: 1,
        step: { kind: 'click', selector: '#x' },
        title: '<script>alert(1)</script>',
        status: 'failed',
        ms: 10,
        error: '<b>bad</b> | table',
      },
    ],
  });
  const md = buildPrComment([run]);
  assert.equal(md.includes('<img src=x'), false);
  assert.equal(md.includes('<script>'), false);
  assert.equal(md.includes('<b>bad</b>'), false);
  assert.match(md, /&lt;script&gt;/);
});

test('init writes a workflow that runs the generated tests folder', () => {
  const cwd = tmpDir();
  const res = initProject(cwd);
  assert.ok(res.created.includes('tests/example.yaml'));
  assert.ok(res.created.includes('.github/workflows/ruvi.yml'));
  const workflow = fs.readFileSync(path.join(cwd, '.github', 'workflows', 'ruvi.yml'), 'utf8');
  assert.equal(workflow.includes('examples/tests/web-demo.yaml'), false);
  assert.match(workflow, /ruviqa run tests --junit ruvi-junit\.xml/);
  assert.equal(/npm ci/.test(workflow), false);
});

test('.env parser handles inline # comments and keeps quoted # values', () => {
  const cwd = tmpDir();
  fs.writeFileSync(
    path.join(cwd, '.env'),
    ['# comment line', 'RUVI_TEST_A=1 # inline comment', 'RUVI_TEST_B="x # y"', 'RUVI_TEST_C=abc#def'].join('\n'),
  );
  delete process.env.RUVI_TEST_A;
  delete process.env.RUVI_TEST_B;
  delete process.env.RUVI_TEST_C;
  loadDotEnv(cwd);
  assert.equal(process.env.RUVI_TEST_A, '1');
  assert.equal(process.env.RUVI_TEST_B, 'x # y');
  assert.equal(process.env.RUVI_TEST_C, 'abc#def');
  delete process.env.RUVI_TEST_A;
  delete process.env.RUVI_TEST_B;
  delete process.env.RUVI_TEST_C;
});
