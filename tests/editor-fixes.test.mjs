import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {editorHtml} from '../dist/server/editor-ui.js';
import {parseSpec} from '../dist/core/spec.js';

const require = createRequire(import.meta.url);
const extension = require.resolve('../ide/vscode/extension.js');
const cart = 'tests/cart.yaml';
const profile = 'tests/profile.yaml';
const shop = 'https://shop.example.test/#cart';

function editor() {
  const controls = new Map();
  function get(id) {
    if (!controls.has(id)) controls.set(id, {value: '', focus() {}, querySelectorAll: () => []});
    return controls.get(id);
  }
  const files = new Map([cart, profile].map(file => [
    file, 'platform: web\ntarget:\n  url: "' + shop + '" # start\nsteps:\n  - click: "#start"\n',
  ]));
  const actions = [];
  const runs = [];
  const ok = body => ({ok: true, json: async () => body});
  async function fetch(url, opts = {}) {
    const body = JSON.parse(opts.body || '{}');
    if (url === '/api/tests') return ok([]);
    if (url.startsWith('/api/test?file=')) {
      const file = decodeURIComponent(url.split('=')[1]);
      return ok({file, yaml: files.get(file)});
    }
    if (url === '/api/test' && opts.method === 'PUT') {
      files.set(body.file, body.yaml);
      return ok({file: body.file});
    }
    if (url === '/api/editor/session') return ok({id: 'session', snapshot: {url: body.url}});
    if (url === '/api/editor/act') {
      actions.push(body);
      return ok({step: '- click: "#checkout"'});
    }
    if (url === '/api/run') {
      runs.push(parseSpec(files.get(body.file), body.file));
      return ok({status: 'passed', steps: []});
    }
    throw new Error('Unexpected request ' + url);
  }
  const ui = vm.createContext({document: {getElementById: get}, confirm: () => true, fetch});
  const source = editorHtml.split('<script>')[1].split('</script>')[0];
  vm.runInContext(source.replace(/\binit\(\);\s*$/, ''), ui);
  ui.renderSnapshot = () => {};
  get('live-action').value = 'click';
  get('live-do').checked = true;
  function delay(endpoint) {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    ui.fetch = async (url, options) => {
      if (url === endpoint) await pending;
      return fetch(url, options);
    };
    return release;
  }
  return {ui, get, files, runs, actions, delay};
}

test('the first live pick replaces only the new test’s example target and assertion', async () => {
  const {ui, get} = editor();
  await ui.newTest();
  const original = get('yaml').value;
  get('live-url').value = shop;
  await ui.liveOpen();
  assert.equal(get('yaml').value, original);
  await ui.pickElement({selector: '#checkout'});
  const spec = parseSpec(get('yaml').value, get('file').value);
  assert.equal(spec.target.url, shop);
  assert.deepEqual(spec.steps.map(s => s.selector), ['#checkout']);
});

test('a live action keeps its destination until the step is recorded', async () => {
  const {ui, get, files, delay, actions, runs} = editor();
  await ui.openTest(cart);
  assert.equal(get('live-url').value, shop);
  await ui.liveOpen();
  const release = delay('/api/editor/act');
  const pending = ui.pickElement({selector: '#checkout'});
  await ui.openTest(profile);
  await ui.runTest();
  assert.equal(get('file').value, cart);
  assert.equal(runs.length, 0);
  release();
  await pending;
  assert.equal(actions.length, 1);
  await ui.runTest();
  assert.deepEqual(runs[0].steps.map(s => s.selector), ['#start', '#checkout']);
  assert.doesNotMatch(files.get(profile), /checkout/);
});

test('edits made after Save starts survive the next Run', async () => {
  const {ui, delay, runs} = editor();
  await ui.openTest(cart);
  const release = delay('/api/test');
  const pending = ui.save();
  ui.insertStep('- click: "#confirm"');
  release();
  await pending;
  await ui.runTest();
  assert.deepEqual(runs[0].steps.map(s => s.selector), ['#start', '#confirm']);
});

test('inserting a step preserves block and flow sequence order, comments and trailing keys', () => {
  const {ui} = editor();
  for (const steps of ['steps:\n- click: "#start"', 'steps: [{click: "#start"}]', 'steps:\n  - click: "#start"']) {
    const yaml = 'platform: web\n' + steps + ' # keep me\nname: Cart\n';
    const edited = ui.appendStep(yaml, '- expectVisible: "#done"');
    const spec = parseSpec(edited, cart);
    assert.equal(spec.name, 'Cart');
    assert.match(edited, /# keep me/);
    assert.deepEqual(spec.steps.map(s => s.kind), ['click', 'expectVisible']);
  }
});

test('VS Code skips nested upload file names when locating a failed step', () => {
  const {findStepLine} = require(extension);
  const yaml = 'steps: # checkout\n  - upload:\n      files:\n        - invoice.txt\n  - click: "#buy"\n';
  assert.equal(findStepLine(yaml, {selector: '#buy'}, 2), 4);
});

function activateExtension(doc) {
  const commands = {};
  const calls = [];
  const opened = [];
  const errors = [];
  const vscode = {
    commands: {registerCommand(name, handler) { commands[name] = handler; }},
    languages: {createDiagnosticCollection: () => ({set() {}}), registerCodeLensProvider() {}},
    StatusBarAlignment: {Left: 0},
    Uri: {file: file => file},
    env: {openExternal(file) { opened.push(file); }},
    workspace: {
      workspaceFolders: [{uri: {fsPath: process.cwd()}}],
      getConfiguration: () => ({get: () => 'ruvi'}),
    },
    window: {
      activeTextEditor: {document: doc},
      createOutputChannel: () => ({appendLine() {}, show() {}}),
      createStatusBarItem: () => ({show() {}}),
      showErrorMessage: async (msg, ...choices) => {
        errors.push(msg);
        return choices.find(choice => choice === 'Open report');
      },
    },
  };
  const cli = {execFile(_cmd, args, _opts, done) {
    calls.push(args);
    done({code: 1}, JSON.stringify([
      {name: 'Alpha', file: 'a.yaml', id: 'first', status: 'passed', steps: []},
      {name: 'Beta', file: 'b.yaml', id: 'second', status: 'failed', steps: []},
    ]), '');
  }};
  const modules = {vscode, 'node:path': path, 'node:child_process': cli, 'node:fs': {existsSync: () => true}};
  const module = {exports: {}};
  vm.runInNewContext(fs.readFileSync(extension, 'utf8'), {module, process, require: key => modules[key]});
  module.exports.activate({subscriptions: []});
  return {commands, calls, errors, opened};
}

test('VS Code aborts after a declined save, then opens the reported failure for changed tests', async () => {
  const doc = {uri: {fsPath: cart}, isDirty: true, save: async () => false};
  const {commands, calls, errors, opened} = activateExtension(doc);
  await commands['ruvi.runTest']();
  assert.equal(calls.length, 0);
  assert.match(errors[0], /save/i);
  doc.isDirty = false;
  await commands['ruvi.runChanged']();
  assert.deepEqual([...calls[0]], ['run', '--json', '--changed']);
  assert.match(errors[1], /Beta/);
  assert.equal(opened[0], path.join(process.cwd(), 'runs', 'second', 'report.html'));
});
