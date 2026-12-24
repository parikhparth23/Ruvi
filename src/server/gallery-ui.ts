export const galleryHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>RUVI — Screenshot gallery</title>
<link rel="icon" type="image/x-icon" href="/favicon.ico?v=2" />
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #0b1016; color: #e6edf3; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  a { color: #7fb5ff; }
  [hidden] { display: none !important; }
  header { border-bottom: 1px solid #1c2632; background: #0d141c; }
  .wrap { max-width: 1240px; margin: 0 auto; padding: 0 20px; }
  header .wrap { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding-top: 18px; padding-bottom: 18px; flex-wrap: wrap; }
  .brand { display: flex; align-items: center; gap: 12px; }
  .logo { width: 34px; height: 34px; flex: none; }
  .logo svg { width: 100%; height: 100%; display: block; }
  h1 { font-size: 18px; margin: 0; letter-spacing: -.01em; }
  .tagline { color: #8b9aab; font-size: 13px; }
  nav { display: flex; gap: 8px; flex-wrap: wrap; }
  .pill { font-size: 12px; color: #9fb0c3; border: 1px solid #223041; padding: 5px 10px; border-radius: 999px; background: #101923; text-decoration: none; }
  .pill:hover { border-color: #3a5d86; color: #e6edf3; }
  main { padding: 24px 0 80px; }
  .bar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; margin-bottom: 10px; }
  .chips { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .chip { font: inherit; font-size: 13px; border-radius: 8px; padding: 7px 12px; cursor: pointer; border: 1px solid #2a3a4c; background: #17222e; color: #e6edf3; }
  .chip:hover:not(:disabled) { border-color: #4a6380; background: #1b2938; }
  .chip.on { background: #2f6fde; border-color: #2f6fde; color: #fff; font-weight: 600; }
  .chip:disabled { opacity: .45; cursor: default; }
  .chip.compare { margin-left: 6px; border-color: #2f6fde; color: #bcd4ff; }
  .chip.compare:not(:disabled) { background: #2f6fde; color: #fff; }
  .tools { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  input[type=search] { font: inherit; font-size: 13px; background: #0b1219; border: 1px solid #223041; color: #e6edf3; border-radius: 8px; padding: 8px 10px; width: 240px; max-width: 100%; }
  input[type=search]:focus { outline: none; border-color: #3a5d86; }
  .count { color: #8b9aab; font-size: 13px; margin-bottom: 6px; min-height: 18px; }
  .hint { color: #8be0b8; font-size: 12.5px; margin-bottom: 10px; min-height: 16px; }
  .hint.bad { color: #ffb3be; }
  .gallery { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 14px; }
  .shot-card { position: relative; background: #101821; border: 1px solid #1c2836; border-radius: 12px; overflow: hidden; display: flex; flex-direction: column; }
  .shot-card.picked { border-color: #2f6fde; box-shadow: 0 0 0 1px #2f6fde; }
  .shot-card .thumb { display: block; background: #070b10; aspect-ratio: 16 / 10; overflow: hidden; }
  .shot-card .thumb img { width: 100%; height: 100%; object-fit: cover; object-position: top left; display: block; transition: transform .15s ease; }
  .shot-card .thumb:hover img { transform: scale(1.03); }
  .pick-wrap { position: absolute; top: 8px; left: 8px; z-index: 2; display: flex; align-items: center; gap: 5px; background: rgba(11, 16, 22, .86); border: 1px solid #2a3a4c; border-radius: 8px; padding: 4px 7px 4px 5px; font-size: 11px; color: #c8d4e2; cursor: pointer; user-select: none; }
  .pick-wrap input { margin: 0; accent-color: #2f6fde; cursor: pointer; }
  .shot-card .info { padding: 10px 12px 12px; display: flex; flex-direction: column; gap: 4px; flex: 1; }
  .shot-card .label { font-size: 13px; font-weight: 600; line-height: 1.35; word-break: break-word; }
  .shot-card .src { font-size: 12px; color: #8b9aab; line-height: 1.35; word-break: break-word; }
  .shot-card .meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: auto; padding-top: 6px; }
  .shot-card .links { display: flex; gap: 8px; font-size: 12px; align-items: center; }
  .del-btn { font: inherit; font-size: 11.5px; padding: 3px 8px; border-radius: 6px; border: 1px solid #3a2430; background: #1a1218; color: #ff9aa8; cursor: pointer; }
  .del-btn:hover { border-color: #7a2e3e; background: #2a141a; color: #ffc2cb; }
  .badge { display: inline-block; font-size: 10.5px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; padding: 3px 8px; border-radius: 999px; white-space: nowrap; }
  .s-passed { background: #123a2a; color: #7ee2b8; }
  .s-failed { background: #4a1720; color: #ff9aa8; }
  .s-skipped { background: #202b37; color: #9fb0c3; }
  .s-bug { background: #4a1720; color: #ff9aa8; }
  .kind { font-size: 10.5px; padding: 2px 7px; border-radius: 999px; margin-left: 5px; vertical-align: middle; }
  .k-run { background: #13304d; color: #8ec5ff; }
  .k-explore { background: #3a2a4d; color: #d6b6ff; }
  .empty { color: #8b9aab; font-size: 14px; line-height: 1.6; padding: 30px 0; }
  .empty code { background: #0b1219; border: 1px solid #1c2836; padding: 1px 5px; border-radius: 5px; font-size: 12.5px; }
  .err { background: #2a141a; border: 1px solid #4a1f29; color: #ffb3be; border-radius: 8px; padding: 9px 11px; font-size: 13px; }
  /* Compare modal */
  .modal { position: fixed; inset: 0; z-index: 50; background: rgba(3, 6, 10, .82); display: flex; align-items: flex-start; justify-content: center; padding: 28px 16px; overflow: auto; }
  .modal-box { background: #0f1620; border: 1px solid #243449; border-radius: 14px; width: min(1180px, 100%); padding: 16px 18px 20px; }
  .cmp-head { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; margin-bottom: 12px; }
  .cmp-head h2 { margin: 0; font-size: 16px; }
  .cmp-controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 12px; }
  .cmp-note { color: #9fb0c3; font-size: 13px; margin-bottom: 10px; min-height: 18px; }
  .cmp-stage { background: #070b10; border: 1px solid #1c2836; border-radius: 10px; padding: 12px; overflow: auto; text-align: center; }
  .cmp-side { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; align-items: start; }
  @media (max-width: 760px) { .cmp-side { grid-template-columns: 1fr; } }
  .cmp-fig { margin: 0; text-align: left; }
  .cmp-fig img { display: block; width: 100%; height: auto; border: 1px solid #233142; border-radius: 8px; background: #fff; }
  .cmp-fig figcaption { color: #c8d4e2; font-size: 12.5px; margin-top: 6px; word-break: break-word; }
  .ov { position: relative; display: inline-block; max-width: 100%; line-height: 0; }
  .ov img { display: block; max-width: 100%; height: auto; border: 1px solid #233142; border-radius: 8px; background: #fff; }
  .ov img.top { position: absolute; top: 0; left: 0; width: 100%; height: 100%; object-fit: fill; }
  .cmp-slider { display: flex; gap: 10px; align-items: center; max-width: 460px; margin: 0 auto 10px; color: #c8d4e2; font-size: 12.5px; }
  .cmp-slider input[type=range] { flex: 1; accent-color: #2f6fde; }
  .cmp-stage canvas { max-width: 100%; height: auto; border: 1px solid #233142; border-radius: 8px; background: #111; display: inline-block; }
  .cmp-legend { color: #9fb0c3; font-size: 12.5px; margin-top: 8px; }
</style>
</head>
<body>
<header>
  <div class="wrap">
    <div class="brand">
      <div class="logo" aria-hidden="true"><svg viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#f1ebdd"/><g transform="translate(16 16) scale(0.86) translate(-16 -16)"><ellipse cx="16.8" cy="20.6" rx="10.2" ry="6.6" fill="#ac3a22"/><path d="M24.4 15.6 28.2 12.2l-1.2 5.6Z" fill="#ac3a22"/><circle cx="11.6" cy="12.6" r="5.6" fill="#ac3a22"/><path d="M6.9 11.7 2.2 13.4l4.8 1.2Z" fill="#0b1016"/><circle cx="10.2" cy="11.4" r="1.15" fill="#f1ebdd"/></g></svg></div>
      <div>
        <h1>RUVI screenshot gallery</h1>
        <div class="tagline">Every screenshot from your test runs and explore sessions</div>
      </div>
    </div>
    <nav>
      <a class="pill" href="/app">Dashboard</a>
      <a class="pill" href="/editor">Editor</a>
      <a class="pill" href="/">Website</a>
    </nav>
  </div>
</header>
<main class="wrap">
  <div class="bar">
    <div class="chips" id="chips">
      <button class="chip on" data-filter="all">All</button>
      <button class="chip" data-filter="run">Runs</button>
      <button class="chip" data-filter="explore">Explores</button>
      <button class="chip" data-filter="fail">Failed &amp; bugs</button>
      <button class="chip compare" id="compare-btn" disabled title="Tick the Compare box on two screenshots, then press this">Compare (0/2)</button>
      <button class="chip" id="clear-pick" hidden>Clear picks</button>
    </div>
    <div class="tools">
      <input id="q" type="search" placeholder="Filter by test, step, explore..." />
    </div>
  </div>
  <div class="count" id="count">Loading screenshots...</div>
  <div class="hint" id="hint"></div>
  <div class="gallery" id="gallery"></div>
</main>

<div class="modal" id="cmp" hidden>
  <div class="modal-box" role="dialog" aria-modal="true" aria-label="Compare screenshots">
    <div class="cmp-head">
      <h2>Compare screenshots</h2>
      <button class="chip" id="cmp-close">Close</button>
    </div>
    <div class="cmp-controls">
      <button class="chip cmp-mode on" data-mode="side">Side by side</button>
      <button class="chip cmp-mode" data-mode="overlay">Overlay (fade)</button>
      <button class="chip cmp-mode" data-mode="diff">Difference</button>
    </div>
    <div class="cmp-note" id="cmp-note"></div>
    <div class="cmp-stage" id="cmp-stage"></div>
  </div>
</div>

<script>
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
let items = [];
let filter = 'all';
let query = '';
let selected = [];
let cmpMode = 'side';
let cmpTimer = null;

function setHint(text, bad) {
  const el = $('hint');
  el.textContent = text || '';
  el.className = 'hint' + (bad ? ' bad' : '');
}

function visible() {
  const q = query.trim().toLowerCase();
  return items.filter((it) => {
    if (filter === 'run' && it.kind !== 'run') return false;
    if (filter === 'explore' && it.kind !== 'explore') return false;
    if (filter === 'fail' && !(it.status === 'failed' || it.status === 'bug')) return false;
    if (q && !(String(it.label) + ' ' + String(it.name) + ' ' + String(it.platform)).toLowerCase().includes(q)) return false;
    return true;
  });
}

function updateCompareBar() {
  const btn = $('compare-btn');
  btn.textContent = 'Compare (' + selected.length + '/2)';
  btn.disabled = selected.length !== 2;
  $('clear-pick').hidden = selected.length === 0;
}

function render() {
  const list = visible();
  const host = $('gallery');
  const total = items.length;
  $('count').textContent = total === 0
    ? 'No screenshots yet.'
    : list.length + ' of ' + total + ' screenshot' + (total === 1 ? '' : 's') + (filter === 'fail' ? ' · failed steps and bug evidence' : '');
  if (list.length === 0) {
    host.innerHTML = total === 0
      ? '<div class="empty">No screenshots yet. Run a test that fails or run <code>ruvi explore</code> to collect screenshots. They appear here with step labels.</div>'
      : '<div class="empty">No screenshots match this filter.</div>';
    updateCompareBar();
    return;
  }
  host.innerHTML = list.map((it) => {
    const picked = selected.some((s) => s.url === it.url);
    return '<article class="shot-card' + (picked ? ' picked' : '') + '" data-kind="' + esc(it.kind) + '" data-id="' + esc(it.sourceId) + '" data-url="' + esc(it.url) + '">' +
      '<label class="pick-wrap" title="Tick two screenshots, then press Compare"><input type="checkbox" class="pick" data-url="' + esc(it.url) + '"' + (picked ? ' checked' : '') + ' /> Compare</label>' +
      '<a class="thumb" href="' + esc(it.url) + '" target="_blank" rel="noopener" title="Open full size"><img loading="lazy" src="' + esc(it.url) + '" alt="' + esc(it.label) + '" /></a>' +
      '<div class="info">' +
        '<div class="label">' + esc(it.label) + '<span class="kind k-' + esc(it.kind) + '">' + esc(it.kind) + '</span></div>' +
        '<div class="src">' + esc(it.name) + '</div>' +
        '<div class="meta">' +
          '<span class="badge s-' + esc(it.status) + '">' + esc(it.status === 'bug' ? 'bug evidence' : it.status) + '</span>' +
          '<span class="links"><a href="' + esc(it.url) + '" target="_blank" rel="noopener">Open image</a><a href="' + esc(it.reportUrl) + '" target="_blank" rel="noopener">Report</a>' +
          '<button type="button" class="del-btn" data-del-kind="' + esc(it.kind) + '" data-del-id="' + esc(it.sourceId) + '" data-del-name="' + esc(it.name) + '" title="Delete this ' + esc(it.kind) + ' and all its screenshots">Delete</button></span>' +
        '</div>' +
      '</div>' +
    '</article>';
  }).join('');
  updateCompareBar();
}

function togglePick(url, checked) {
  const it = items.find((x) => x.url === url);
  if (!it) return;
  if (checked) {
    if (selected.length >= 2) {
      const box = document.querySelector('.pick[data-url="' + (window.CSS && CSS.escape ? CSS.escape(url) : url) + '"]');
      if (box) box.checked = false;
      setHint('Pick only two screenshots to compare. Clear a pick first.', true);
      return;
    }
    selected.push({ url: it.url, label: it.label, name: it.name });
    setHint('');
  } else {
    selected = selected.filter((s) => s.url !== url);
  }
  render();
}

async function delEntry(kind, id, name) {
  const what = kind === 'run' ? 'test run' : 'explore session';
  if (!confirm('Delete this ' + what + ' and all of its screenshots? This removes its folder and cannot be undone.')) return;
  try {
    const res = await fetch('/api/gallery', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, id }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    setHint('Deleted ' + what + ' and its screenshots.');
    await load();
  } catch (err) {
    setHint('Delete failed: ' + err.message, true);
  }
}

async function load() {
  try {
    const res = await fetch('/api/gallery');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    items = Array.isArray(data) ? data : [];
    selected = selected.filter((s) => items.some((it) => it.url === s.url));
    render();
  } catch (err) {
    $('gallery').innerHTML = '<div class="err">Cannot load the gallery: ' + esc(err.message) + '</div>';
    $('count').textContent = '';
  }
}

/* ------------------------------- compare view ------------------------------- */

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Cannot load image: ' + url));
    img.src = url;
  });
}

function dimsText(a, b) {
  const da = a.naturalWidth + 'x' + a.naturalHeight;
  const db = b.naturalWidth + 'x' + b.naturalHeight;
  return a.naturalWidth === b.naturalWidth && a.naturalHeight === b.naturalHeight
    ? 'Both images are ' + da + '.'
    : 'Different sizes: A is ' + da + ', B is ' + db + '.';
}

function sideHtml(a, b) {
  return '<div class="cmp-side">' +
    '<figure class="cmp-fig"><img src="' + esc(a.url) + '" alt="Screenshot A" /><figcaption><strong>A:</strong> ' + esc(a.label) + '</figcaption></figure>' +
    '<figure class="cmp-fig"><img src="' + esc(b.url) + '" alt="Screenshot B" /><figcaption><strong>B:</strong> ' + esc(b.label) + '</figcaption></figure>' +
  '</div>';
}

async function showCompare(mode) {
  const [a, b] = selected;
  if (!a || !b) return;
  cmpMode = mode;
  document.querySelectorAll('.cmp-mode').forEach((btn) => btn.classList.toggle('on', btn.dataset.mode === mode));
  const stage = $('cmp-stage');
  const note = $('cmp-note');
  let ia, ib;
  try {
    ia = await loadImage(a.url);
    ib = await loadImage(b.url);
  } catch (err) {
    note.textContent = err.message;
    stage.innerHTML = '';
    return;
  }
  const same = ia.naturalWidth === ib.naturalWidth && ia.naturalHeight === ib.naturalHeight;
  if (mode === 'side') {
    note.textContent = dimsText(ia, ib);
    stage.innerHTML = sideHtml(a, b);
    return;
  }
  if (mode === 'overlay') {
    note.textContent = dimsText(ia, ib) + ' Drag the slider: 0% shows A, 100% shows B.' + (same ? '' : ' Images of different sizes are stretched to match.');
    stage.innerHTML = '<div class="cmp-slider"><span>A</span><input type="range" id="cmp-opacity" min="0" max="100" value="50" /><span>B</span></div>' +
      '<div class="ov"><img src="' + esc(a.url) + '" alt="Screenshot A" /><img class="top" id="cmp-top" src="' + esc(b.url) + '" alt="Screenshot B" style="opacity:.5" /></div>' +
      '<div class="cmp-legend">A: ' + esc(a.label) + ' · B: ' + esc(b.label) + '</div>';
    $('cmp-opacity').addEventListener('input', () => { $('cmp-top').style.opacity = String(Number($('cmp-opacity').value) / 100); });
    return;
  }
  // Difference
  if (!same) {
    note.textContent = 'Cannot diff different sizes (' + ia.naturalWidth + 'x' + ia.naturalHeight + ' vs ' + ib.naturalWidth + 'x' + ib.naturalHeight + '). Showing them side by side.';
    stage.innerHTML = sideHtml(a, b);
    return;
  }
  const w = ia.naturalWidth, h = ia.naturalHeight;
  const ca = document.createElement('canvas'); ca.width = w; ca.height = h;
  const cb = document.createElement('canvas'); cb.width = w; cb.height = h;
  const xa = ca.getContext('2d', { willReadFrequently: true }); const xb = cb.getContext('2d', { willReadFrequently: true });
  xa.drawImage(ia, 0, 0); xb.drawImage(ib, 0, 0);
  const da = xa.getImageData(0, 0, w, h); const db = xb.getImageData(0, 0, w, h);
  const out = xa.createImageData(w, h);
  let changed = 0;
  for (let i = 0; i < da.data.length; i += 4) {
    const d = Math.abs(da.data[i] - db.data[i]) + Math.abs(da.data[i + 1] - db.data[i + 1]) + Math.abs(da.data[i + 2] - db.data[i + 2]);
    if (d > 30) {
      changed++;
      out.data[i] = 255; out.data[i + 1] = 64; out.data[i + 2] = 64; out.data[i + 3] = 255;
    } else {
      const g = Math.round((da.data[i] * 0.3 + da.data[i + 1] * 0.59 + da.data[i + 2] * 0.11) * 0.55 + 70);
      out.data[i] = g; out.data[i + 1] = g; out.data[i + 2] = g; out.data[i + 3] = 255;
    }
  }
  xa.putImageData(out, 0, 0);
  const pct = ((changed / (w * h)) * 100).toFixed(2);
  note.textContent = pct + '% of pixels differ (' + changed.toLocaleString() + ' of ' + (w * h).toLocaleString() + ' pixels). Red = changed, grey = same.';
  stage.innerHTML = '';
  ca.style.maxWidth = '100%';
  stage.appendChild(ca);
  const legend = document.createElement('div');
  legend.className = 'cmp-legend';
  legend.textContent = 'A: ' + a.label + ' · B: ' + b.label;
  stage.appendChild(legend);
}

function openCompare() {
  if (selected.length !== 2) return;
  $('cmp').hidden = false;
  showCompare('side');
}

function closeCompare() {
  $('cmp').hidden = true;
  $('cmp-stage').innerHTML = '';
}

/* --------------------------------- events ---------------------------------- */

$('chips').addEventListener('click', (event) => {
  const chip = event.target.closest('.chip[data-filter]');
  if (!chip) return;
  filter = chip.dataset.filter;
  document.querySelectorAll('.chip[data-filter]').forEach((c) => c.classList.toggle('on', c === chip));
  render();
});
$('q').addEventListener('input', () => { query = $('q').value; render(); });
$('compare-btn').addEventListener('click', openCompare);
$('clear-pick').addEventListener('click', () => { selected = []; setHint(''); render(); });
$('cmp-close').addEventListener('click', closeCompare);
$('cmp').addEventListener('click', (event) => { if (event.target === $('cmp')) closeCompare(); });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !$('cmp').hidden) closeCompare(); });
$('cmp').addEventListener('click', (event) => {
  const btn = event.target.closest('.cmp-mode');
  if (btn) showCompare(btn.dataset.mode);
});
$('gallery').addEventListener('change', (event) => {
  const box = event.target.closest('.pick');
  if (box) togglePick(box.dataset.url, box.checked);
});
$('gallery').addEventListener('click', (event) => {
  const btn = event.target.closest('.del-btn');
  if (btn) delEntry(btn.dataset.delKind, btn.dataset.delId, btn.dataset.delName);
});
load();
</script>
</body>
</html>`;
