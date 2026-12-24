/**
 * Local visual editor page (/editor): pick a test, edit its YAML, add steps
 * from a palette, save, and run it without leaving the browser.
 * Self-contained HTML, no build step, same server as the dashboard.
 */

const PALETTE: Array<[string, string]> = [
  ['click', '- click: "#submit"'],
  ['fill', '- fill: { selector: "#email", value: "buyer@example.com" }'],
  ['select', '- select: { selector: "#country", value: "DE" }'],
  ['upload', '- upload: { selector: "#photo", files: ["test.png"] }'],
  ['download', '- download: "#report-link"'],
  ['drag', '- drag: { from: "#source", to: "#target" }'],
  ['press', '- press: "Enter"'],
  ['expectText', '- expectText: "Welcome"'],
  ['expectVisible', '- expectVisible: "#dashboard"'],
  ['expectHidden', '- expectHidden: ".spinner"'],
  ['wait', '- wait: 500'],
  ['goto', '- goto: "https://example.com/next"'],
  ['visual', '- visual: home'],
  ['use', '- use: sign-in'],
  ['email', '- email: { name: otp, subject: "code", regex: "([0-9]{6})" }'],
  ['sms', '- sms: { name: code, regex: "([0-9]{6})" }'],
  ['act', '- act: "Search for headphones and add the cheapest one to the cart"'],
  ['input', '- input: { prompt: "the coupon field", value: "SAVE10" }'],
  ['assert', '- assert: "The order summary shows one item"'],
  ['query', '- query: { prompt: "Read the order total", name: total }'],
];

const TEMPLATE = `name: New test
platform: web
target:
  url: https://example.com
steps:
  - expectText: "Example Domain"
`;

export const editorHtml = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>RUVI Editor</title>
<link rel="icon" type="image/x-icon" href="/favicon.ico?v=2" />
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: #f4f6f9; color: #17202a; }
  a { color: #1f5fd1; }
  header { display: flex; flex-wrap: wrap; gap: 10px 18px; align-items: center; justify-content: space-between; padding: 12px 18px; background: #101823; color: #fff; }
  header .brand { font-weight: 700; font-size: 16px; letter-spacing: .02em; }
  header .brand span { color: #6ea8ff; }
  header nav a { color: #cfe0ff; text-decoration: none; font-size: 13px; margin-left: 14px; }
  header nav a:hover { text-decoration: underline; }
  main { display: grid; grid-template-columns: 230px minmax(0, 1fr) 340px; gap: 14px; padding: 14px; align-items: start; }
  @media (max-width: 1000px) { main { grid-template-columns: 1fr; } }
  .card { background: #fff; border: 1px solid #dfe5ec; border-radius: 12px; padding: 14px; }
  h2 { font-size: 12px; margin: 0 0 10px; color: #44515f; text-transform: uppercase; letter-spacing: .05em; }
  .test-btn { display: block; width: 100%; text-align: left; border: 1px solid transparent; background: #f6f8fb; border-radius: 8px; padding: 8px 10px; margin-bottom: 6px; cursor: pointer; font: inherit; font-size: 13px; }
  .test-btn:hover { background: #eaf1fb; }
  .test-btn.active { border-color: #1f5fd1; background: #eaf1fb; }
  .test-btn small { display: block; color: #6a7785; font-size: 11px; margin-top: 2px; word-break: break-all; }
  .test-btn .err { color: #a40e26; font-size: 11px; }
  input[type=text], textarea { width: 100%; font: inherit; }
  input[type=text] { border: 1px solid #cfd8e3; border-radius: 8px; padding: 8px 10px; font-size: 13px; }
  textarea { border: 1px solid #cfd8e3; border-radius: 8px; padding: 10px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; line-height: 1.5; min-height: 420px; resize: vertical; tab-size: 2; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  button { font: inherit; font-size: 13px; border: 1px solid #cfd8e3; background: #fff; border-radius: 8px; padding: 7px 12px; cursor: pointer; }
  button:hover { background: #f1f5fa; }
  button.primary { background: #1f5fd1; border-color: #1f5fd1; color: #fff; }
  button.primary:hover { background: #1a52b8; }
  button:disabled { opacity: .55; cursor: default; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
  .chips button { padding: 4px 9px; font-size: 12px; border-radius: 999px; background: #f6f8fb; }
  .msg { font-size: 12px; margin-top: 8px; min-height: 16px; color: #44515f; }
  .msg.ok { color: #116329; }
  .msg.bad { color: #a40e26; white-space: pre-wrap; }
  .badge { display: inline-block; padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; }
  .pass { background: #dafbe1; color: #116329; }
  .fail { background: #ffebe9; color: #a40e26; }
  .skip { background: #eaeef2; color: #57606a; }
  .step { display: grid; grid-template-columns: 22px minmax(0, 1fr); gap: 8px; padding: 8px 0; border-top: 1px solid #edf1f5; font-size: 13px; }
  .step .idx { color: #7b8794; }
  .step .title { font-weight: 600; word-break: break-word; }
  .step .detail { color: #5a6877; font-size: 12px; margin-top: 2px; white-space: pre-wrap; word-break: break-word; }
  .step .err { color: #82071e; background: #ffebe9; border-radius: 6px; padding: 6px 8px; font-size: 12px; margin-top: 4px; white-space: pre-wrap; word-break: break-word; }
  .step .ms { color: #6a7785; font-size: 11px; margin-left: 6px; font-weight: 400; }
  .shot { display: block; max-width: 100%; margin-top: 6px; border: 1px solid #dfe5ec; border-radius: 8px; }
  .muted { color: #5a6877; font-size: 12px; }
  .meta { color: #5a6877; font-size: 12px; margin: 6px 0 10px; }
  .stack > * + * { margin-top: 10px; }
  #live-card { grid-column: 2 / 4; }
  @media (max-width: 1000px) { #live-card { grid-column: auto; } }
  .live-tools { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 10px; }
  .live-tools select { font: inherit; font-size: 13px; border: 1px solid #cfd8e3; border-radius: 8px; padding: 6px 9px; background: #fff; }
  #live-url { flex: 1 1 280px; width: auto; }
  #live-value { flex: 1 1 200px; width: auto; }
  .stage-wrap { position: relative; display: inline-block; width: 100%; max-width: 1100px; border: 1px solid #dfe5ec; border-radius: 10px; overflow: hidden; background: #eef2f7; }
  .stage-wrap img { display: block; width: 100%; height: auto; }
  .hotspot { position: absolute; border: 2px solid rgba(31, 95, 209, 0.8); background: rgba(31, 95, 209, 0.16); border-radius: 4px; padding: 0; margin: 0; cursor: pointer; }
  .hotspot:hover { background: rgba(31, 95, 209, 0.4); border-color: #0f3f9c; }
  .hotspot span { position: absolute; left: -2px; top: -2px; transform: translateY(-100%); background: #1f5fd1; color: #fff; font-size: 10px; line-height: 1.2; padding: 2px 5px; border-radius: 3px 3px 0 0; white-space: nowrap; display: none; pointer-events: none; }
  .hotspot:hover span { display: block; }
</style>
</head>
<body>
<header>
  <div class="brand">RUVI <span>Editor</span></div>
  <nav>
    <a href="/app">Dashboard</a>
    <a href="/gallery">Gallery</a>
    <a href="/">Website</a>
  </nav>
</header>
<main>
  <aside class="card">
    <h2>Tests</h2>
    <div id="tests"><div class="muted">Loading...</div></div>
    <div style="margin-top: 12px; border-top: 1px solid #edf1f5; padding-top: 10px">
      <button id="new-btn" style="width: 100%">+ New test</button>
    </div>
  </aside>

  <section class="card stack">
    <div>
      <h2>File</h2>
      <input id="file" type="text" placeholder="tests/my-test.yaml" spellcheck="false" />
      <div class="muted" style="margin-top: 6px">Relative to the project folder. Use the tests folder so the Dashboard can run it.</div>
    </div>
    <div>
      <h2>YAML steps</h2>
      <textarea id="yaml" spellcheck="false" placeholder="Pick a test on the left, or press New test."></textarea>
      <div class="chips" id="palette" title="Click to add a step to the end of the steps list"></div>
    </div>
    <div class="row">
      <button class="primary" id="save-btn">Save</button>
      <button id="run-btn">Run</button>
      <label class="muted"><input id="dry" type="checkbox" /> Dry run (simulate steps)</label>
      <span class="muted" style="margin-left: auto">Ctrl+S saves</span>
    </div>
    <div class="msg" id="save-msg"></div>
  </section>

  <section class="card">
    <h2>Run result</h2>
    <div id="result"><div class="muted">Press Run to run the saved test here.</div></div>
  </section>

  <section class="card" id="live-card">
    <h2>Point-and-click builder (live page)</h2>
    <div class="live-tools">
      <input id="live-url" type="text" placeholder="http://localhost:3000 or https://example.com" spellcheck="false" />
      <button class="primary" id="live-open">Open live page</button>
      <button id="live-refresh" disabled>Refresh</button>
      <button id="live-close" disabled>Close</button>
    </div>
    <div class="live-tools">
      <span class="muted">Picked element:</span>
      <select id="live-action">
        <option value="click">Click</option>
        <option value="fill">Type text</option>
        <option value="select">Select option</option>
        <option value="expectVisible">Expect visible</option>
        <option value="expectText">Expect text</option>
      </select>
      <input id="live-value" type="text" placeholder="Text to type / option value / expected text" />
      <label class="muted"><input id="live-do" type="checkbox" checked /> Do it on the live page</label>
    </div>
    <div class="muted" style="margin-bottom: 8px">Click a blue box on the live page to add a step to the YAML above. With "Do it on the live page" on, RUVI also clicks or types in the live page, so you can build the flow step by step.</div>
    <div id="live-stage"><div class="muted">Open a live page to pick elements here.</div></div>
    <div class="msg" id="live-msg"></div>
  </section>
</main>
<script>
const PALETTE = ${JSON.stringify(PALETTE)};
const TEMPLATE = ${JSON.stringify(TEMPLATE)};
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
let currentFile = '';
let dirty = false;
let busy = false;
let liveId = '';
let liveBusy = false;
let liveTarget = '';
let testsDir = 'tests';

function setMsg(text, cls) {
  const el = $('save-msg');
  el.textContent = text || '';
  el.className = 'msg' + (cls ? ' ' + cls : '');
}

// One request owns the document at a time. Save can coexist with typing,
// but a load or a live action needs an unchanged destination.
function updateControls() {
  const locked = busy || liveBusy;
  for (const id of ['save-btn', 'run-btn', 'new-btn', 'live-open']) $(id).disabled = locked;
  for (const id of ['live-close', 'live-refresh']) $(id).disabled = locked || !liveId;
  for (const button of $('tests').querySelectorAll('.test-btn')) button.disabled = locked;
  const plain = isPlainTextFile();
  $('palette').title = plain ? 'Type plain-English steps in the editor. The palette adds YAML only.' : 'Click to append a YAML step';
  for (const button of $('palette').querySelectorAll('button')) button.disabled = plain || $('yaml').readOnly;
  $('live-url').readOnly = locked;
}

function setBusy(on, freeze = false) {
  busy = on;
  $('file').readOnly = $('yaml').readOnly = on && freeze;
  updateControls();
}

function setLiveBusy(on) {
  liveBusy = on;
  $('file').readOnly = $('yaml').readOnly = on;
  updateControls();
}

async function loadTests() {
  try {
    const res = await fetch('/api/tests');
    const tests = await res.json();
    const host = $('tests');
    if (!Array.isArray(tests) || tests.length === 0) {
      host.innerHTML = '<div class="muted">No tests yet. Press New test.</div>';
      return;
    }
    host.innerHTML = tests.map((t) => {
      const active = t.file === currentFile ? ' active' : '';
      return '<button class="test-btn' + active + '" data-file="' + esc(t.file) + '">' + esc(t.name || t.file) + '<small>' + esc(t.file) + '</small>' + (t.error ? '<span class="err">' + esc(t.error) + '</span>' : '') + '</button>';
    }).join('');
    host.querySelectorAll('.test-btn').forEach((b) => b.addEventListener('click', () => openTest(b.getAttribute('data-file'))));
    updateControls();
  } catch (err) {
    $('tests').innerHTML = '<div class="muted">Cannot load tests: ' + esc(err.message) + '</div>';
  }
}

async function openTest(file) {
  if (busy || liveBusy) return;
  if (dirty && !confirm('Discard unsaved changes?')) return;
  setBusy(true, true);
  setMsg('Loading...', '');
  try {
    const res = await fetch('/api/test?file=' + encodeURIComponent(file));
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    // A preview opened before selecting a document can be used for the
    // first test. Switching documents always starts a fresh session.
    if (currentFile || $('yaml').value) resetLive();
    currentFile = data.file;
    $('file').value = data.file;
    $('yaml').value = data.yaml;
    $('yaml').selectionStart = $('yaml').selectionEnd = $('yaml').value.length;
    $('live-url').value = isPlainTextFile() ? '' : targetUrl(data.yaml);
    $('result').innerHTML = '<div class="muted">Press Run to run the saved test here.</div>';
    dirty = false;
    setMsg('Loaded ' + data.file, 'ok');
    await loadTests();
  } catch (err) {
    setMsg('Cannot open: ' + err.message, 'bad');
  } finally {
    setBusy(false);
  }
}

async function newTest() {
  if (busy || liveBusy) return;
  if (dirty && !confirm('Discard unsaved changes?')) return;
  setBusy(true, true);
  resetLive();
  currentFile = '';
  // Pick a file name that does not exist yet, so a second new test never replaces the first.
  let candidate = testsDir + '/new-test.yaml';
  try {
    const res = await fetch('/api/tests');
    const list = await res.json();
    const taken = new Set((Array.isArray(list) ? list : []).map((t) => String(t.file || '').replace(/\\/g, '/')));
    if (taken.has(candidate)) {
      for (let n = 2; n < 1000; n++) {
        const next = testsDir + '/new-test-' + n + '.yaml';
        if (!taken.has(next)) { candidate = next; break; }
      }
    }
  } catch (err) {
    // the server still rejects overwriting a new test
  }
  $('file').value = candidate;
  $('yaml').value = TEMPLATE;
  $('yaml').selectionStart = $('yaml').selectionEnd = $('yaml').value.length;
  $('live-url').value = 'https://example.com';
  dirty = true;
  setMsg('New test. Change the file name if you like, then Save.', '');
  $('result').innerHTML = '<div class="muted">Press Run to run the saved test here.</div>';
  setBusy(false);
  loadTests();
  $('file').focus();
}

function isPlainTextFile() {
  return $('file').value.trim().toLowerCase().endsWith('.txt');
}

// Read only the target block. A goto or launch later in the file is not
// the initial page. Preserve fragments in both quoted and unquoted URLs.
function targetUrl(yaml) {
  const lines = yaml.split(/\r?\n/);
  const i = lines.findIndex((line) => /^target\s*:/.test(line));
  if (i < 0) return '';
  let value = lines[i].replace(/^target\s*:\s*/, '');
  if (value.startsWith('{')) {
    const match = value.match(/[{,]\s*url\s*:\s*("(?:\\.|[^"])*"|'(?:''|[^'])*'|[^,}]+)/);
    value = match ? match[1] : '';
  } else {
    value = '';
    for (const line of lines.slice(i + 1)) {
      if (/^\s*(?:#|$)/.test(line)) continue;
      if (/^\S/.test(line)) break;
      const match = line.match(/^\s+url\s*:\s*(.*)/);
      if (match) { value = match[1]; break; }
    }
  }
  const quoted = value.match(/^("(?:\\.|[^"])*"|'(?:''|[^'])*')/);
  if (!quoted) return value.replace(/\s+#.*$/, '').trim();
  if (quoted[1][0] === "'") return quoted[1].slice(1, -1).replace(/''/g, "'");
  try { return JSON.parse(quoted[1]); } catch { return ''; }
}

// Preserve the user's formatting and comments. Refuse unsupported shapes
// before sending any live action instead of introducing a duplicate steps key.
function appendStep(yaml, text) {
  // Called without text to validate the destination before a live action.
  const lines = yaml.split(/\r?\n/);
  const i = lines.findIndex((line) => /^steps\s*:/.test(line));
  if (i < 0) {
    if (/^\s*(?:\{|\[|['"]?steps['"]?\s*:)/m.test(yaml)) throw new Error('Use a top-level steps list to add steps.');
    if (text === undefined) return;
    return (yaml.trim() ? yaml.trimEnd() + '\n' : '') + 'steps:\n  ' + text.trimStart() + '\n';
  }
  const header = lines[i];
  const flow = header.match(/^(steps\s*:\s*\[)(.*)(\]\s*(?:#.*)?)$/);
  if (flow) {
    if (text === undefined) return;
    const items = flow[2].trimEnd();
    const step = text.replace(/^-\s+/, '');
    lines[i] = flow[1] + items + (items ? (items.endsWith(',') ? ' ' : ', ') : '') + '{' + step + '}' + flow[3];
  } else {
    if (!/^steps\s*:\s*(?:#.*)?$/.test(header)) throw new Error('Use a block list or a single-line list under steps.');
    let indent = '  ';
    let end = i + 1;
    let first = true;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (/^\s*(?:#|$)/.test(line)) continue;
      const item = line.match(/^(\s*)-(?:\s|$)/);
      if (!item && /^\S/.test(line)) break;
      if (first) {
        if (!item) throw new Error('Use a list under steps before inserting a step.');
        indent = item[1];
        first = false;
      }
      end = j + 1;
    }
    if (text === undefined) return;
    const stepLine = indent + String(text).trimStart();
    lines.splice(end, 0, stepLine);
  }
  return lines.join('\n').replace(/\n?$/, '\n');
}

function insertStep(text) {
  if (isPlainTextFile()) {
    setMsg('Plain-English .txt tests are plain text. Add lines in the box (for example "Check the cart shows 1 item."). The YAML step palette is for .yaml tests.', 'bad');
    return false;
  }
  const ta = $('yaml');
  try {
    ta.value = appendStep(ta.value, text);
  } catch (err) {
    setMsg(err.message, 'bad');
    return false;
  }
  ta.selectionStart = ta.selectionEnd = ta.value.length;
  ta.focus();
  dirty = true;
  return true;
}

async function save(silent) {
  if (busy || liveBusy) return false;
  const file = $('file').value.trim();
  const yaml = $('yaml').value;
  if (!file) { setMsg('Enter a file name first, for example tests/login.yaml', 'bad'); return false; }
  if (!yaml.trim()) { setMsg('The test is empty.', 'bad'); return false; }
  setBusy(true);
  try {
    const res = await fetch('/api/test', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file, yaml, create: !currentFile, original: currentFile || undefined }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    currentFile = data.file;
    if ($('file').value.trim() === file) $('file').value = data.file;
    dirty = $('file').value.trim() !== data.file || $('yaml').value !== yaml;
    await loadTests();
    if (dirty) {
      setMsg('Saved the earlier version. Save your newer edits before running.', 'bad');
      return false;
    }
    if (!silent) setMsg('Saved ' + data.file + ' — ' + data.name + ' (' + data.platform + ')', 'ok');
    return true;
  } catch (err) {
    setMsg(err.message, 'bad');
    return false;
  } finally {
    setBusy(false);
  }
}

function renderRun(run) {
  const host = $('result');
  if (!run || !run.steps) { host.innerHTML = '<div class="muted">No result.</div>'; return; }
  const steps = run.steps.map((s) => {
    const shot = s.screenshot ? '<a target="_blank" rel="noopener" href="/runs/' + esc(run.id) + '/' + esc(s.screenshot) + '"><img class="shot" src="/runs/' + esc(run.id) + '/' + esc(s.screenshot) + '" alt="Step ' + esc(s.index) + '" /></a>' : '';
    const diff = s.diff ? '<div class="detail">Visual diff (red = changed pixels)</div><img class="shot" src="/runs/' + esc(run.id) + '/' + esc(s.diff) + '" alt="Visual diff" />' : '';
    const cls = s.status === 'passed' ? 'pass' : s.status === 'failed' ? 'fail' : 'skip';
    return '<div class="step"><div class="idx">' + esc(s.index) + '</div><div>' +
      '<div class="title">' + esc(s.title) + ' <span class="badge ' + cls + '">' + esc(s.status) + '</span><span class="ms">' + esc(s.ms) + ' ms</span></div>' +
      (s.detail ? '<div class="detail">' + esc(s.detail) + '</div>' : '') +
      (s.error ? '<div class="err">' + esc(s.error) + '</div>' : '') + shot + diff +
      '</div></div>';
  }).join('');
  const caseResults = Array.isArray(run.cases) && run.cases.length > 1
    ? '<div class="meta">' + run.cases.map((c) =>
        '<div><span class="badge ' + (c.status === 'passed' ? 'pass' : 'fail') + '">' + esc(c.status) + '</span> ' +
        esc(c.caseLabel || c.name) + ' · <a target="_blank" rel="noopener" href="/runs/' + esc(c.runId) + '/report.html">Full report</a>' +
        (c.error ? ' — ' + esc(String(c.error).split('\n')[0]) : '') + '</div>'
      ).join('') + '</div>'
    : '';
  host.innerHTML =
    '<div class="row"><span class="badge ' + (run.status === 'passed' ? 'pass' : 'fail') + '">' + esc(run.status) + '</span>' +
    '<strong>' + esc(run.name) + '</strong></div>' +
    '<div class="meta">' + esc(run.platform) + (run.dryRun ? ' · dry run (simulated)' : '') + ' · ' + esc(run.durationMs) + ' ms' +
    ' · <a target="_blank" rel="noopener" href="/runs/' + esc(run.id) + '/report.html">Full report</a></div>' +
    (run.error ? '<div class="err">' + esc(run.error) + '</div>' : '') + caseResults + steps;
}

async function runTest() {
  if (busy || liveBusy) return;
  if (dirty || !currentFile) {
    const ok = await save(true);
    if (!ok) return;
  }
  const file = currentFile;
  setBusy(true, true);
  $('result').innerHTML = '<div class="muted">Running ' + esc(file) + '...</div>';
  setMsg('Running...', '');
  try {
    const res = await fetch('/api/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file, dryRun: $('dry').checked }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    renderRun(data);
    setMsg(data.status === 'passed' ? 'Run passed.' : 'Run ' + data.status + '.', data.status === 'passed' ? 'ok' : 'bad');
  } catch (err) {
    $('result').innerHTML = '<div class="muted">The run did not start: ' + esc(err.message) + '</div>';
    setMsg('Run failed: ' + err.message, 'bad');
  } finally {
    setBusy(false);
  }
}

function setLiveMsg(text, cls) {
  const el = $('live-msg');
  el.textContent = text || '';
  el.className = 'msg' + (cls ? ' ' + cls : '');
}

function resetLive() {
  const id = liveId;
  clearLive();
  setLiveMsg('', '');
  if (id) fetch('/api/editor/session?id=' + encodeURIComponent(id), { method: 'DELETE' }).catch(() => {});
}

function clearLive() {
  liveId = '';
  liveTarget = '';
  $('live-stage').innerHTML = '<div class="muted">Open a live page to pick elements here.</div>';
  $('live-close').disabled = true;
  $('live-refresh').disabled = true;
}

function renderSnapshot(snap) {
  $('live-stage').innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'stage-wrap';
  const img = document.createElement('img');
  img.src = snap.screenshot;
  img.alt = snap.title || 'Live page';
  wrap.appendChild(img);
  const vw = snap.viewport.width;
  const vh = snap.viewport.height;
  for (const el of snap.elements) {
    const b = el.box;
    const left = Math.max(0, Math.min(vw - 4, b.x));
    const top = Math.max(0, Math.min(vh - 4, b.y));
    const w = Math.min(b.width, vw - left);
    const h = Math.min(b.height, vh - top);
    if (w < 4 || h < 4) continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hotspot';
    btn.style.left = (left / vw * 100) + '%';
    btn.style.top = (top / vh * 100) + '%';
    btn.style.width = (w / vw * 100) + '%';
    btn.style.height = (h / vh * 100) + '%';
    btn.title = el.selector + (el.name ? ' — ' + el.name : '');
    const tagEl = document.createElement('span');
    tagEl.textContent = el.selector;
    btn.appendChild(tagEl);
    btn.addEventListener('click', () => pickElement(el));
    wrap.appendChild(btn);
  }
  $('live-stage').appendChild(wrap);
  $('live-close').disabled = false;
  $('live-refresh').disabled = false;
}

async function liveOpen() {
  if (busy || liveBusy) return;
  const url = $('live-url').value.trim();
  if (!url) { setLiveMsg('Enter the page URL first.', 'bad'); return; }
  setLiveBusy(true);
  setLiveMsg('Opening ' + url + ' ...', '');
  try {
    if (liveId) {
      await fetch('/api/editor/session?id=' + encodeURIComponent(liveId), { method: 'DELETE' }).catch(() => {});
      clearLive();
    }
    const res = await fetch('/api/editor/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    liveId = data.id;
    liveTarget = url;
    renderSnapshot(data.snapshot);
    setLiveMsg('Live page open: ' + (data.snapshot.title || data.snapshot.url), 'ok');
  } catch (err) {
    setLiveMsg('Cannot open the page: ' + err.message, 'bad');
  } finally {
    setLiveBusy(false);
  }
}

async function liveRefresh() {
  if (!liveId || busy || liveBusy) return;
  setLiveBusy(true);
  try {
    const res = await fetch('/api/editor/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: liveId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    renderSnapshot(data.snapshot);
    setLiveMsg('Page refreshed.', 'ok');
  } catch (err) {
    setLiveMsg('Refresh failed: ' + err.message, 'bad');
    if (/closed/i.test(err.message)) clearLive();
  } finally {
    setLiveBusy(false);
  }
}

async function liveClose() {
  if (!liveId || busy || liveBusy) return;
  resetLive();
  setLiveMsg('Live page closed.', '');
}

async function pickElement(el) {
  if (busy) return;
  if (!liveId || liveBusy) return;
  if (isPlainTextFile()) {
    // Do not click or type on the live page when the result cannot be added to the test.
    setLiveMsg('Plain-English .txt tests are plain text. The live builder does not run actions or add YAML steps for a .txt test. Type a plain-English line in the text box instead.', 'bad');
    return;
  }
  const action = $('live-action').value;
  const file = $('file').value.trim();
  const yaml = $('yaml').value;
  if (!/\.ya?ml$/i.test(file) || !yaml.trim()) {
    setLiveMsg('Create or open a YAML test before recording steps.', 'bad');
    return;
  }
  const fresh = !currentFile && yaml === TEMPLATE;
  if (!fresh && liveTarget && targetUrl(yaml) !== liveTarget) {
    setLiveMsg('The live page and target.url differ. Update target.url or reopen the test’s start page before recording.', 'bad');
    return;
  }
  const value = $('live-value').value;
  const live = $('live-do').checked && (action === 'click' || action === 'fill' || action === 'select');
  setLiveBusy(true);
  setLiveMsg('Adding step...', '');
  try {
    appendStep(yaml);
    const res = await fetch('/api/editor/act', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: liveId, action, selector: el.selector, text: el.text, value, live }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    if ($('file').value.trim() !== file || $('yaml').value !== yaml) {
      setLiveMsg('The document changed before the step was ready. No step was added.', 'bad');
      return;
    }
    // Replace the example target and assertion only on the first successful
    // pick in a pristine new document. Previewing a page never edits a file.
    if (fresh && liveTarget) {
      $('yaml').value = 'name: New test\nplatform: web\ntarget:\n  url: ' + JSON.stringify(liveTarget) + '\nsteps:\n';
    }
    const added = insertStep(data.step);
    if (data.snapshot) renderSnapshot(data.snapshot);
    if (added) {
      setLiveMsg('Added ' + data.step + (live ? ' (and did it on the live page)' : ''), 'ok');
    } else {
      setLiveMsg('The step was not added to the editor.', 'bad');
    }
  } catch (err) {
    setLiveMsg('Could not add the step: ' + err.message, 'bad');
  } finally {
    setLiveBusy(false);
  }
}

function init() {
  clearLive();
  $('live-open').addEventListener('click', liveOpen);
  $('live-refresh').addEventListener('click', liveRefresh);
  $('live-close').addEventListener('click', liveClose);
  $('palette').innerHTML = PALETTE.map((p, i) => '<button type="button" data-i="' + i + '" title="' + esc(p[1]) + '">+ ' + esc(p[0]) + '</button>').join('');
  $('palette').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => insertStep(PALETTE[Number(b.getAttribute('data-i'))][1])));
  $('save-btn').addEventListener('click', () => save(false));
  $('run-btn').addEventListener('click', runTest);
  $('new-btn').addEventListener('click', newTest);
  $('yaml').addEventListener('input', () => { dirty = true; });
  $('file').addEventListener('input', () => { dirty = true; updateControls(); });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(false); }
  });
  setBusy(true, true);
  fetch('/api/status')
    .then((r) => (r.ok ? r.json() : undefined))
    .then((s) => {
      if (s && typeof s.testsDir === 'string' && s.testsDir) testsDir = s.testsDir.replace(/\/+$/, '');
      $('file').placeholder = testsDir + '/my-test.yaml';
    })
    .catch(() => {})
    .finally(() => {
      const params = new URLSearchParams(location.search);
      const wanted = params.get('file');
      setBusy(false);
      if (wanted) openTest(wanted);
      else loadTests();
    });
}
init();
</script>
</body>
</html>`;
