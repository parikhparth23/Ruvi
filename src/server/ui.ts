export const dashboardHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>RUVI — AI QA for web, mobile, and desktop</title>
<link rel="icon" type="image/x-icon" href="/favicon.ico?v=2" />
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #0b1016; color: #e6edf3; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  a { color: #7fb5ff; }
  header { border-bottom: 1px solid #1c2632; background: #0d141c; }
  .wrap { max-width: 1160px; margin: 0 auto; padding: 0 20px; }
  header .wrap { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding-top: 18px; padding-bottom: 18px; flex-wrap: wrap; }
  .brand { display: flex; align-items: center; gap: 12px; }
  .logo { width: 34px; height: 34px; flex: none; }
  .logo svg { width: 100%; height: 100%; display: block; }
  h1 { font-size: 18px; margin: 0; letter-spacing: -.01em; }
  .tagline { color: #8b9aab; font-size: 13px; }
  .pills { display: flex; gap: 8px; flex-wrap: wrap; }
  .pill { font-size: 12px; color: #9fb0c3; border: 1px solid #223041; padding: 5px 10px; border-radius: 999px; background: #101923; }
  .pill.ok { color: #8be0b8; border-color: #1d4a37; }
  .pill.warn { color: #ffd18c; border-color: #4a361c; }
  main { padding: 26px 0 60px; }
  .grid { display: grid; grid-template-columns: minmax(300px, 390px) 1fr; gap: 20px; align-items: start; }
  @media (max-width: 880px) { .grid { grid-template-columns: 1fr; } }
  .card { background: #101821; border: 1px solid #1c2836; border-radius: 14px; padding: 16px 18px; margin-bottom: 18px; }
  .card h2 { font-size: 12px; text-transform: uppercase; letter-spacing: .07em; color: #8b9aab; margin: 0 0 12px; }
  .test { padding: 12px 0; border-top: 1px solid #1a2532; }
  .test:first-child { border-top: 0; padding-top: 2px; }
  .test .name { font-weight: 650; font-size: 14px; margin-bottom: 5px; line-height: 1.35; }
  .test .file { color: #76879a; font-size: 12px; margin-bottom: 9px; word-break: break-all; }
  .test .actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .badge { display: inline-block; font-size: 11px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; padding: 3px 8px; border-radius: 999px; }
  .p-web { background: #13304d; color: #8ec5ff; }
  .p-android { background: #123a2a; color: #7ee2b8; }
  .p-ios { background: #2b2440; color: #c8b6ff; }
  .p-desktop { background: #3c2c17; color: #ffcc80; }
  .p-electron { background: #173a3f; color: #7fdfe8; }
  button { font: inherit; font-size: 13px; border-radius: 8px; padding: 7px 12px; cursor: pointer; border: 1px solid #2a3a4c; background: #17222e; color: #e6edf3; }
  button:hover:not(:disabled) { border-color: #4a6380; background: #1b2938; }
  button.primary { background: #2f6fde; border-color: #2f6fde; color: #fff; font-weight: 600; }
  button.primary:hover:not(:disabled) { background: #3f7eea; border-color: #3f7eea; }
  button:disabled { opacity: .5; cursor: default; }
  .empty { color: #76879a; font-size: 13px; line-height: 1.55; }
  .empty code { background: #0b1219; border: 1px solid #1c2836; padding: 1px 5px; border-radius: 5px; font-size: 12px; }
  .run-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; }
  .run-title { font-size: 16px; font-weight: 650; }
  .status { display: inline-block; font-size: 11px; font-weight: 800; letter-spacing: .05em; text-transform: uppercase; padding: 4px 10px; border-radius: 999px; }
  .s-passed { background: #123a2a; color: #7ee2b8; }
  .s-failed { background: #4a1720; color: #ff9aa8; }
  .s-skipped { background: #202b37; color: #9fb0c3; }
  .s-error { background: #4a1720; color: #ff9aa8; }
  .s-running { background: #3b3212; color: #ffd66b; }
  .meta { color: #8b9aab; font-size: 12.5px; margin-bottom: 12px; word-break: break-word; }
  .step { display: grid; grid-template-columns: 28px 1fr auto; gap: 10px; padding: 10px 0; border-top: 1px solid #1a2532; align-items: start; }
  .step:first-child { border-top: 0; }
  .step .idx { color: #66788c; font-variant-numeric: tabular-nums; font-size: 13px; padding-top: 1px; }
  .st { width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 800; margin-top: 1px; }
  .st.passed { background: #123a2a; color: #7ee2b8; }
  .st.failed { background: #4a1720; color: #ff9aa8; }
  .st.skipped { background: #202b37; color: #8796a8; }
  .step .title { font-size: 13.5px; line-height: 1.45; word-break: break-word; }
  .step .ms { color: #76879a; font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .detail { color: #93a4b8; font-size: 12.5px; margin-top: 4px; white-space: pre-wrap; word-break: break-word; }
  .err { margin-top: 7px; background: #2a141a; border: 1px solid #4a1f29; color: #ffb3be; border-radius: 8px; padding: 9px 11px; font-size: 12.5px; white-space: pre-wrap; word-break: break-word; }
  .shot { display: block; margin-top: 9px; max-width: 100%; max-height: 340px; border: 1px solid #233142; border-radius: 8px; }
  .video { display: block; margin-top: 9px; width: 100%; max-height: 420px; border: 1px solid #233142; border-radius: 8px; background: #000; }
  .cached { font-size: 10.5px; background: #12304a; color: #8ec5ff; padding: 2px 6px; border-radius: 999px; margin-left: 5px; vertical-align: middle; }
  .healed { font-size: 10.5px; background: #2b1f45; color: #c8b6ff; padding: 2px 6px; border-radius: 999px; margin-left: 5px; vertical-align: middle; }
  .history { display: flex; flex-direction: column; gap: 8px; }
  .hrow { display: flex; gap: 10px; align-items: center; justify-content: space-between; padding: 9px 0; border-top: 1px solid #1a2532; cursor: pointer; font-size: 13px; }
  .hrow:first-child { border-top: 0; }
  .hrow:hover .hname { color: #fff; }
  .hname { color: #c8d4e2; font-weight: 550; }
  .hmeta { color: #76879a; font-size: 12px; }
  .banner { background: #2a1f12; border: 1px solid #4a361c; color: #ffd18c; border-radius: 10px; padding: 10px 12px; font-size: 13px; margin-bottom: 18px; display: none; white-space: pre-wrap; }
  .banner.show { display: block; }
  pre.q { margin: 0; background: #0b1219; border: 1px solid #1c2836; border-radius: 8px; padding: 10px 12px; font-size: 12.5px; overflow: auto; color: #b8c7d8; }
  .form { display: flex; flex-direction: column; gap: 9px; }
  .form input[type=text], .form input:not([type]), .form textarea { width: 100%; font: inherit; font-size: 13px; background: #0b1219; border: 1px solid #223041; color: #e6edf3; border-radius: 8px; padding: 8px 10px; resize: vertical; }
  .form input:focus, .form textarea:focus { outline: none; border-color: #3a5d86; }
  .form .row { display: flex; gap: 14px; align-items: center; flex-wrap: wrap; font-size: 12.5px; color: #9fb0c3; }
  .form .row input[type=number] { width: 58px; font: inherit; background: #0b1219; border: 1px solid #223041; color: #e6edf3; border-radius: 6px; padding: 4px 6px; }
  .form label.check { display: inline-flex; gap: 6px; align-items: center; cursor: pointer; }
  .form .actions { display: flex; gap: 8px; flex-wrap: wrap; }
  .bug { border: 1px solid #4a1f29; background: #1c1217; border-radius: 10px; padding: 12px 14px; margin-bottom: 12px; }
  .bug-head { display: flex; justify-content: space-between; gap: 10px; align-items: start; flex-wrap: wrap; }
  .bug h3 { margin: 0; font-size: 14px; }
  .bug p { margin: 7px 0 0; font-size: 13px; color: #d3dde8; line-height: 1.5; }
  .bug ol { margin: 7px 0 0; padding-left: 20px; font-size: 13px; color: #d3dde8; }
  .sev { display: inline-block; font-size: 10.5px; font-weight: 800; letter-spacing: .04em; text-transform: uppercase; padding: 3px 8px; border-radius: 999px; }
  .sev-critical { background: #a40e26; color: #fff; }
  .sev-high { background: #5c1a23; color: #ffb3be; }
  .sev-medium { background: #3b3212; color: #ffd66b; }
  .sev-low { background: #202b37; color: #9fb0c3; }
  .case-head { display: flex; justify-content: space-between; gap: 10px; align-items: center; margin-top: 14px; padding-top: 12px; border-top: 1px solid #1a2532; }
  .case-head:first-child { margin-top: 0; padding-top: 0; border-top: 0; }
  .case-head h3 { margin: 0; font-size: 13.5px; }
  .diag { background: #101a26; border: 1px solid #223d57; border-radius: 10px; padding: 12px 14px; margin-top: 12px; }
  .diag h3 { margin: 0 0 6px; font-size: 13px; color: #8ec5ff; }
  .diag ul { margin: 6px 0 0; padding-left: 18px; font-size: 12.5px; color: #c8d4e2; }
  .pending { display: flex; gap: 10px; align-items: center; padding: 10px 0; border-top: 1px solid #1a2532; }
  .pending:first-child { border-top: 0; }
  .pending img { width: 96px; height: auto; border-radius: 6px; border: 1px solid #233142; }
  .pending .grow { flex: 1; min-width: 0; }
</style>
</head>
<body>
<header>
  <div class="wrap">
    <div class="brand">
      <div class="logo" aria-hidden="true"><svg viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#f1ebdd"/><g transform="translate(16 16) scale(0.86) translate(-16 -16)"><ellipse cx="16.8" cy="20.6" rx="10.2" ry="6.6" fill="#ac3a22"/><path d="M24.4 15.6 28.2 12.2l-1.2 5.6Z" fill="#ac3a22"/><circle cx="11.6" cy="12.6" r="5.6" fill="#ac3a22"/><path d="M6.9 11.7 2.2 13.4l4.8 1.2Z" fill="#0b1016"/><circle cx="10.2" cy="11.4" r="1.15" fill="#f1ebdd"/></g></svg></div>
      <div>
        <h1>RUVI</h1>
        <div class="tagline">AI QA for web, mobile, and desktop apps</div>
      </div>
    </div>
    <div class="pills">
      <a class="pill" href="/gallery" style="text-decoration: none; color: inherit" title="Screenshots from runs and explores">Gallery</a>
      <a class="pill" href="/editor" style="text-decoration: none; color: inherit" title="Edit tests in the browser">Open editor</a>
      <div class="pill" id="model-pill">Model: checking...</div>
      <div class="pill" id="summary">Loading...</div>
    </div>
  </div>
</header>
<main class="wrap">
  <div id="banner" class="banner"></div>
  <div class="grid">
    <section>
      <div class="card">
        <h2>Tests</h2>
        <div id="tests"><div class="empty">Loading tests...</div></div>
        <div class="form" style="margin-top: 12px; border-top: 1px solid #1a2532; padding-top: 12px">
          <div class="row">
            <label class="check"><input id="opt-video" type="checkbox" /> Record video</label>
            <label class="check"><input id="opt-heal" type="checkbox" /> Heal selectors</label>
          </div>
        </div>
      </div>

      <div class="card">
        <h2>Explore (AI bug bash)</h2>
        <div class="form">
          <input id="ex-url" placeholder="https://shop.example.com or examples/demo-app/index.html" />
          <textarea id="ex-brief" rows="2" placeholder="What should the agent try? For example: Search for headphones, add one to the cart, and check out."></textarea>
          <div class="row">
            <label>Max cases <input id="ex-cases" type="number" min="1" max="20" value="5" /></label>
            <label class="check"><input id="ex-save" type="checkbox" /> Save cases as tests</label>
          </div>
          <div class="actions">
            <button class="primary" id="ex-run">Explore</button>
            <button id="ex-dry">Dry run</button>
          </div>
        </div>
      </div>

      <div class="card">
        <h2>Generate a test</h2>
        <div class="form">
          <input id="gen-url" placeholder="Page URL to test" />
          <input id="gen-brief" placeholder="Brief: search for headphones and add the cheapest one to the cart" />
          <div class="actions"><button id="gen-run">Generate YAML test</button></div>
        </div>
      </div>

      <div class="card">
        <h2>Pending visual changes</h2>
        <div id="pending"><div class="empty">No pending visual baselines.</div></div>
      </div>

      <div class="card">
        <h2>Recent explores</h2>
        <div id="explores" class="history"><div class="empty">No explore sessions yet.</div></div>
      </div>
      <div class="card">
        <h2>Recent runs</h2>
        <div id="history" class="history"><div class="empty">No runs yet.</div></div>
      </div>
    </section>
    <section>
      <div class="card" id="run-card">
        <h2>Run result</h2>
        <div id="result"><div class="empty">Pick a test on the left and press <strong>Run</strong>. Use <strong>Dry run</strong> to check the flow without an app or an AI key.</div></div>
      </div>
      <div class="card" id="explore-card" style="display: none">
        <h2>Explore result</h2>
        <div id="explore-result"></div>
      </div>
    </section>
  </div>
</main>
<script>
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
let busy = false;
let exploresCache = [];

function showBanner(msg) {
  const el = $('banner');
  el.textContent = msg || '';
  el.className = 'banner' + (msg ? ' show' : '');
}

function setBusy(on) {
  busy = on;
  document.querySelectorAll('button').forEach((b) => { b.disabled = on; });
}

async function loadStatus() {
  try {
    const s = await (await fetch('/api/status')).json();
    const pill = $('model-pill');
    const ai = s.ai || {};
    if (ai.configured) {
      const kind = ai.provider === 'ollama' ? 'Ollama' : 'API';
      pill.textContent = 'Model: ' + ai.model + ' (' + kind + ')';
      pill.className = 'pill ok';
      pill.title = ai.baseUrl + (ai.family ? ' · family ' + ai.family : '');
    } else if (ai.ollama && ai.ollama.running) {
      pill.textContent = 'Model: none — Ollama has ' + ai.ollama.models.length + ' model(s)';
      pill.className = 'pill warn';
      pill.title = ai.hint || '';
    } else {
      pill.textContent = 'Model: none — run ruvi local';
      pill.className = 'pill warn';
      pill.title = ai.hint || '';
    }
  } catch (err) {
    $('model-pill').textContent = 'Model: unknown';
  }
}

async function loadTests() {
  try {
    const tests = await (await fetch('/api/tests')).json();
    const host = $('tests');
    if (!Array.isArray(tests) || tests.length === 0) {
      host.innerHTML = '<div class="empty">No tests found. Add a YAML file to the tests folder, or use <strong>Generate a test</strong> below.</div>';
      return;
    }
    host.innerHTML = tests.map((t) => {
      if (t.error) {
        return '<div class="test"><div class="name">' + esc(t.file) + '</div><div class="err">' + esc(t.error) + '</div></div>';
      }
      return '<div class="test">' +
        '<div class="name">' + esc(t.name) + '</div>' +
        '<div class="file">' + esc(t.file) + '</div>' +
        '<div class="actions">' +
          '<span class="badge p-' + esc(t.platform) + '">' + esc(t.platform) + '</span>' +
          '<button class="primary" data-run="' + esc(t.file) + '" data-dry="0">Run</button>' +
          '<button data-run="' + esc(t.file) + '" data-dry="1">Dry run</button>' +
          '<a class="pill" style="text-decoration: none; color: inherit" href="/editor?file=' + encodeURIComponent(t.file) + '">Edit</a>' +
        '</div>' +
      '</div>';
    }).join('');
  } catch (err) {
    $('tests').innerHTML = '<div class="empty">Cannot load tests: ' + esc(err.message) + '</div>';
  }
}

async function loadRuns() {
  try {
    const runs = await (await fetch('/api/runs')).json();
    const host = $('history');
    if (!Array.isArray(runs) || runs.length === 0) {
      host.innerHTML = '<div class="empty">No runs yet.</div>';
      return;
    }
    host.innerHTML = runs.slice(0, 12).map((r) =>
      '<div class="hrow" data-runid="' + esc(r.id) + '">' +
        '<div><div class="hname">' + esc(r.name) + '</div><div class="hmeta">' + esc(r.platform) + (r.dryRun ? ' · dry run' : '') + (r.video ? ' · video' : '') + ' · ' + esc(new Date(r.startedAt).toLocaleString()) + '</div></div>' +
        '<span class="status s-' + esc(r.status) + '">' + esc(r.status) + '</span>' +
      '</div>'
    ).join('');
    $('summary').textContent = runs.length + ' run' + (runs.length === 1 ? '' : 's') + ' saved';
  } catch (err) {
    $('history').innerHTML = '<div class="empty">Cannot load runs: ' + esc(err.message) + '</div>';
  }
}

function renderRun(run) {
  const host = $('result');
  if (!run) { host.innerHTML = '<div class="empty">Run not found.</div>'; return; }
  const steps = (run.steps || []).map((s) => {
    const shot = s.screenshot ? '<img class="shot" src="/runs/' + esc(run.id) + '/' + esc(s.screenshot) + '" alt="Step ' + esc(s.index) + ' screenshot" />' : '';
    const diff = s.diff ? '<div class="detail">Visual diff (red = changed pixels):</div><img class="shot" src="/runs/' + esc(run.id) + '/' + esc(s.diff) + '" alt="Visual diff" />' : '';
    const tags = (s.cached ? '<span class="cached">cached</span>' : '') + (s.healed ? '<span class="healed">healed</span>' : '');
    return '<div class="step">' +
      '<div class="idx">' + esc(s.index) + '</div>' +
      '<div><div class="title">' + esc(s.title) + tags + '</div>' +
        (s.detail ? '<div class="detail">' + esc(s.detail) + '</div>' : '') +
        (s.error ? '<div class="err">' + esc(s.error) + '</div>' : '') + shot + diff +
      '</div>' +
      '<div class="ms">' + (s.status === 'skipped' ? 'skipped' : esc(s.ms) + ' ms') + '</div>' +
    '</div>';
  }).join('');

  const video = run.video
    ? '<div style="margin-top:14px"><h2>Video</h2><video class="video" controls src="/runs/' + esc(run.id) + '/' + esc(run.video) + '"></video></div>'
    : '';

  const queries = run.queries && Object.keys(run.queries).length
    ? '<div style="margin-top:14px"><h2>Queries</h2><pre class="q">' + esc(JSON.stringify(run.queries, null, 2)) + '</pre></div>'
    : '';

  const usage = run.aiUsage && run.aiUsage.calls
    ? '<div class="meta" style="margin-top:10px">AI usage: ' + esc(run.aiUsage.calls) + ' call(s) · ' + esc(run.aiUsage.durationMs) + ' ms · est. $' + esc(Number(run.aiUsage.estimatedCostUsd || 0).toFixed(4)) + (run.aiUsage.totalTokens != null ? ' · ' + esc(run.aiUsage.totalTokens) + ' tokens' : '') + '</div>'
    : '';
  const trace = run.trace
    ? '<div class="meta">Trace: <a href="/runs/' + esc(run.id) + '/' + esc(run.trace) + '" download>trace.zip</a> (open with <code>ruvi trace ' + esc(run.id) + '</code>)</div>'
    : '';
  const diag = run.diagnosis
    ? '<div class="diag"><h3>Diagnosis (' + esc(run.diagnosis.cause) + (run.diagnosis.ai ? ', AI' : '') + ')</h3><div class="detail">' + esc(run.diagnosis.summary) + '</div>' +
      ((run.diagnosis.evidence || []).length ? '<ul>' + run.diagnosis.evidence.map((e) => '<li>' + esc(e) + '</li>').join('') + '</ul>' : '') +
      ((run.diagnosis.suggestions || []).length ? '<div class="detail" style="margin-top:8px"><strong>Suggested fixes</strong></div><ul>' + run.diagnosis.suggestions.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ul>' : '') +
      '</div>'
    : '';
  const caseResults = Array.isArray(run.cases) && run.cases.length > 1
    ? '<div style="margin-top:14px"><h2>Cases</h2>' + run.cases.map((c) =>
        '<div class="hmeta"><span class="status ' + esc(c.status === 'passed' ? 's-passed' : 's-failed') + '">' + esc(c.status) + '</span> ' +
        '<b>' + esc(c.caseLabel || c.name) + '</b>' +
        ' · <a href="/runs/' + esc(c.runId) + '/report.html" target="_blank" rel="noopener">Full report</a>' +
        (c.error ? '<div class="err">' + esc(String(c.error).split('\\n')[0]) + '</div>' : '') +
        '</div>'
      ).join('') + '</div>'
    : '';

  host.innerHTML =
    '<div class="run-head">' +
      '<div class="run-title">' + esc(run.name) + '</div>' +
      '<span class="status s-' + esc(run.status) + '">' + esc(run.status) + '</span>' +
    '</div>' +
    '<div class="meta">' + esc(run.platform) + (run.dryRun ? ' · dry run (simulated)' : '') + ' · ' + esc(run.durationMs) + ' ms · ' + esc(new Date(run.startedAt).toLocaleString()) +
      ' · <a href="/runs/' + esc(run.id) + '/report.html" target="_blank" rel="noopener">Full report</a>' +
      ' · <a href="/runs/' + esc(run.id) + '/report.md" target="_blank" rel="noopener">Markdown</a></div>' +
    (run.error ? '<div class="err">' + esc(run.error) + '</div>' : '') +
    caseResults + diag + usage + trace + steps + video + queries;
}

async function runTest(file, dryRun) {
  if (busy) return;
  setBusy(true);
  showBanner('');
  $('result').innerHTML = '<div class="run-head"><div class="run-title">' + esc(file) + '</div><span class="status s-running">running</span></div>' +
    '<div class="empty">' + (dryRun ? 'Simulating steps...' : 'Running the test...') + '</div>';
  $('run-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  try {
    const res = await fetch('/api/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file, dryRun: !!dryRun, video: $('opt-video').checked, heal: $('opt-heal').checked }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    renderRun(data);
    loadRuns();
  } catch (err) {
    showBanner('Run failed to start: ' + err.message);
    $('result').innerHTML = '<div class="empty">The run did not start. Check the message above.</div>';
  } finally {
    setBusy(false);
  }
}

function renderExplore(r) {
  const host = $('explore-result');
  $('explore-card').style.display = '';
  if (!r) { host.innerHTML = '<div class="empty">Explore result not found.</div>'; return; }
  const statusCls = r.status === 'passed' ? 's-passed' : r.status === 'failed' ? 's-failed' : 's-error';
  const bugs = (r.bugs || []).map((b) => {
    const shots = (b.evidence || []).map((ev) => '<img class="shot" src="/explores/' + esc(r.id) + '/' + esc(ev) + '" alt="' + esc(b.id) + ' evidence" />').join('');
    const repro = (b.reproSteps || []).map((s) => '<li>' + esc(s) + '</li>').join('');
    return '<div class="bug">' +
      '<div class="bug-head"><h3>' + esc(b.id) + ' — ' + esc(b.title) + '</h3><span class="sev sev-' + esc(b.severity) + '">' + esc(b.severity) + '</span></div>' +
      '<div class="hmeta" style="margin-top:4px">' + esc(b.confidence) + ' · case: ' + esc(b.caseTitle) + '</div>' +
      '<p><strong>Expected:</strong> ' + esc(b.expected) + '</p>' +
      '<p><strong>Actual:</strong> ' + esc(b.actual) + '</p>' +
      (repro ? '<p><strong>Steps to reproduce:</strong></p><ol>' + repro + '</ol>' : '') +
      shots +
    '</div>';
  }).join('');
  const cases = (r.cases || []).map((c, ci) => {
    const cls = c.status === 'passed' ? 's-passed' : c.status === 'failed' ? 's-failed' : 's-skipped';
    const steps = (c.steps || []).map((s, si) => {
      const shot = s.screenshot ? '<img class="shot" src="/explores/' + esc(r.id) + '/' + esc(s.screenshot) + '" alt="Step screenshot" />' : '';
      return '<div class="step">' +
        '<div class="idx">' + (si + 1) + '</div>' +
        '<div><div class="title">' + esc(s.title) + '</div>' +
          (s.detail ? '<div class="detail">' + esc(s.detail) + '</div>' : '') +
          (s.error ? '<div class="err">' + esc(s.error) + '</div>' : '') + shot +
        '</div>' +
        '<div class="ms">' + (s.status === 'passed' ? '✓' : s.status === 'failed' ? '✕' : '–') + ' ' + esc(s.ms) + ' ms</div>' +
      '</div>';
    }).join('');
    return '<div class="case-head"><h3>' + (ci + 1) + '. ' + esc(c.title) + '</h3><span class="status ' + cls + '">' + esc(c.status) + '</span></div>' +
      '<div class="meta" style="margin:6px 0 4px">' + esc(c.goal || '') + (c.bugId ? ' · ' + esc(c.bugId) : '') + (c.summary ? ' · ' + esc(c.summary) : '') + '</div>' +
      (c.savedTest ? '<div class="hmeta" style="margin-bottom:4px">Saved as test: <code>' + esc(c.savedTest) + '</code></div>' : '') +
      steps;
  }).join('');

  host.innerHTML =
    '<div class="run-head">' +
      '<div class="run-title">' + esc(r.brief) + '</div>' +
      '<span class="status ' + statusCls + '">' + esc(r.status) + '</span>' +
    '</div>' +
    '<div class="meta">' + esc(r.platform) + (r.dryRun ? ' · dry run (simulated)' : '') + ' · model: ' + esc(r.model || 'none') + ' · ' + esc(r.durationMs) + ' ms · ' + esc(new Date(r.startedAt).toLocaleString()) +
      ' · <a href="/explores/' + esc(r.id) + '/report.html" target="_blank" rel="noopener">Full report</a>' +
      ' · <a href="/explores/' + esc(r.id) + '/report.md" target="_blank" rel="noopener">Markdown</a></div>' +
    (r.error ? '<div class="err">' + esc(r.error) + '</div>' : '') +
    '<h2 style="margin-top:14px">Bugs found (' + esc((r.bugs || []).length) + ')</h2>' +
    (bugs || '<div class="empty">No bugs found.</div>') +
    '<h2 style="margin-top:18px">Cases (' + esc((r.cases || []).length) + ')</h2>' +
    cases;
}

async function loadExplores() {
  try {
    const list = await (await fetch('/api/explores')).json();
    exploresCache = Array.isArray(list) ? list : [];
    const host = $('explores');
    if (exploresCache.length === 0) {
      host.innerHTML = '<div class="empty">No explore sessions yet.</div>';
      return;
    }
    host.innerHTML = exploresCache.slice(0, 8).map((r) => {
      const cls = r.status === 'passed' ? 's-passed' : r.status === 'failed' ? 's-failed' : 's-error';
      return '<div class="hrow" data-expid="' + esc(r.id) + '">' +
        '<div><div class="hname">' + esc(r.brief) + '</div><div class="hmeta">' + esc(r.platform) + ' · ' + esc((r.cases || []).length) + ' case(s) · ' + esc((r.bugs || []).length) + ' bug(s)' + (r.dryRun ? ' · dry run' : '') + ' · ' + esc(new Date(r.startedAt).toLocaleString()) + '</div></div>' +
        '<span class="status ' + cls + '">' + esc(r.status) + '</span>' +
      '</div>';
    }).join('');
  } catch (err) {
    $('explores').innerHTML = '<div class="empty">Cannot load explores: ' + esc(err.message) + '</div>';
  }
}

async function runExplore(dryRun) {
  if (busy) return;
  const url = $('ex-url').value.trim();
  const brief = $('ex-brief').value.trim();
  if (!brief) { showBanner('Write a brief first: say what the agent should try.'); return; }
  if (!url) { showBanner('Enter the page URL to explore.'); return; }
  setBusy(true);
  showBanner('');
  $('explore-card').style.display = '';
  $('explore-result').innerHTML = '<div class="run-head"><div class="run-title">' + esc(brief) + '</div><span class="status s-running">running</span></div>' +
    '<div class="empty">' + (dryRun ? 'Simulating the explore session...' : 'Planning cases, driving the app, and checking failures. This can take a few minutes with a local model.') + '</div>';
  $('explore-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  try {
    const res = await fetch('/api/explore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, brief, platform: 'web', maxCases: Number($('ex-cases').value) || 5, dryRun: !!dryRun, saveTests: $('ex-save').checked }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    renderExplore(data);
    loadExplores();
    if ($('ex-save').checked) loadTests();
  } catch (err) {
    showBanner('Explore failed to start: ' + err.message);
    $('explore-result').innerHTML = '<div class="empty">The explore session did not start. Check the message above.</div>';
  } finally {
    setBusy(false);
  }
}

async function loadPending() {
  try {
    const data = await (await fetch('/api/visual/pending')).json();
    const list = Array.isArray(data.pending) ? data.pending : [];
    const host = $('pending');
    if (list.length === 0) {
      host.innerHTML = '<div class="empty">No pending visual baselines. When a visual step changes, approve or reject it here.</div>';
      return;
    }
    host.innerHTML = list.map((p) =>
      '<div class="pending">' +
        '<img src="/api/visual/image?id=' + encodeURIComponent(p.id) + '&v=' + encodeURIComponent(p.sha256 || '') + '" alt="Pending screenshot for ' + esc(p.name) + '" />' +
        '<div class="grow"><div class="hname">' + esc(p.name) + '</div><div class="hmeta">' + esc(p.detail || '') + ' · ' + esc(p.specFile) + '</div>' +
          '<div class="actions" style="margin-top:6px"><button class="primary" data-approve="' + esc(p.id) + '" data-sha="' + esc(p.sha256 || '') + '">Approve baseline</button>' +
          '<button data-reject="' + esc(p.id) + '">Reject</button></div></div>' +
      '</div>'
    ).join('');
  } catch (err) {
    $('pending').innerHTML = '<div class="empty">Cannot load pending visuals: ' + esc(err.message) + '</div>';
  }
}

async function decidePending(id, approve, sha256) {
  if (busy) return;
  setBusy(true);
  try {
    const res = await fetch('/api/visual/' + (approve ? 'approve' : 'reject'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...(approve ? { sha256: sha256 || '' } : {}) }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    showBanner(approve ? 'Baseline approved.' : 'Pending visual rejected.');
    loadPending();
  } catch (err) {
    showBanner('Could not update the pending visual: ' + err.message);
  } finally {
    setBusy(false);
  }
}

async function generateFromUi() {
  if (busy) return;
  const url = $('gen-url').value.trim();
  const brief = $('gen-brief').value.trim();
  if (!url) { showBanner('Enter a page URL to generate a test.'); return; }
  setBusy(true);
  showBanner('');
  try {
    const res = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, brief }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    showBanner('Created ' + data.file + ' (' + (data.steps || []).length + ' steps, model ' + data.model + ').');
    $('gen-url').value = '';
    $('gen-brief').value = '';
    loadTests();
  } catch (err) {
    showBanner('Generate failed: ' + err.message);
  } finally {
    setBusy(false);
  }
}

document.addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-run]');
  if (btn) { runTest(btn.dataset.run, btn.dataset.dry === '1'); return; }
  const approveBtn = event.target.closest('[data-approve]');
  if (approveBtn) { decidePending(approveBtn.dataset.approve, true, approveBtn.dataset.sha); return; }
  const rejectBtn = event.target.closest('[data-reject]');
  if (rejectBtn) { decidePending(rejectBtn.dataset.reject, false); return; }
  if (event.target.closest('#ex-run')) { runExplore(false); return; }
  if (event.target.closest('#ex-dry')) { runExplore(true); return; }
  if (event.target.closest('#gen-run')) { generateFromUi(); return; }
  const row = event.target.closest('[data-runid]');
  if (row) {
    try {
      const res = await fetch('/api/runs/' + encodeURIComponent(row.dataset.runid));
      if (res.ok) renderRun(await res.json());
    } catch { /* ignore */ }
    return;
  }
  const exp = event.target.closest('[data-expid]');
  if (exp) {
    const item = exploresCache.find((r) => r.id === exp.dataset.expid);
    if (item) renderExplore(item);
    return;
  }
});

loadStatus();
loadTests();
loadRuns();
loadExplores();
loadPending();
</script>
</body>
</html>`;
