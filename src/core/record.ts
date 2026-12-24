import fs from 'node:fs';
import path from 'node:path';
import { stringify } from 'yaml';
import { resolveTargetUrl } from '../drivers/util.js';
import { assertYamlOutput, defaultTestsDir, parseSpec, slugify, stepToYaml } from './spec.js';
import type { Step } from './types.js';

export interface RecordedAction {
  /** For drag: selector is the source element and value is the drop target selector. */
  type: 'click' | 'fill' | 'select' | 'press' | 'upload' | 'drag';
  selector: string;
  value?: string;
}

export interface RecordOptions {
  url: string;
  out?: string;
  name?: string;
  durationSec?: number;
  headless?: boolean;
  /** Attach to a browser that is already running with remote debugging, for example http://127.0.0.1:9222. */
  cdp?: string;
  cwd?: string;
  onAction?: (action: RecordedAction, count: number) => void;
}

export interface RecordResult {
  file: string;
  name: string;
  steps: Step[];
  actions: RecordedAction[];
}

/** Convert captured browser actions into RUVI steps. Consecutive fills of the same field collapse into one. */
export function actionsToSteps(actions: RecordedAction[]): Step[] {
  const steps: Step[] = [];
  for (const a of actions) {
    if (!a || !a.selector) continue;
    if (a.type === 'click') steps.push({ kind: 'click', selector: a.selector });
    else if (a.type === 'fill') steps.push({ kind: 'fill', selector: a.selector, value: a.value ?? '' });
    else if (a.type === 'select') steps.push({ kind: 'select', selector: a.selector, value: a.value ?? '' });
    else if (a.type === 'press') steps.push({ kind: 'press', key: a.value ?? 'Enter' });
    else if (a.type === 'upload' && (a.value ?? '') !== '') steps.push({ kind: 'upload', selector: a.selector, files: [a.value!] });
    else if (a.type === 'drag' && (a.value ?? '') !== '') steps.push({ kind: 'drag', from: a.selector, to: a.value! });
  }
  const out: Step[] = [];
  for (const s of steps) {
    const last = out[out.length - 1];
    if (s.kind === 'fill' && last && last.kind === 'fill' && last.selector === s.selector) {
      last.value = s.value;
      continue;
    }
    if (s.kind === 'select' && last && last.kind === 'select' && last.selector === s.selector) {
      last.value = s.value;
      continue;
    }
    if (s.kind === 'upload' && last && last.kind === 'upload' && last.selector === s.selector) {
      last.files = s.files;
      continue;
    }
    out.push(s);
  }
  return out;
}

/** Runs inside the page. Records clicks, typed values, and Enter presses. */
function installRecorderInPage(): void {
  // Replay selectors are resolved in the top-level document.
  if (window !== window.top) return;
  const w = window as unknown as Record<string, unknown>;
  if (w.__ruviRecorderOn) return;
  w.__ruviRecorderOn = true;
  const send = (action: { type: string; selector: string; value?: string }) => {
    try {
      const fn = w.__ruviRecord as ((a: unknown) => void) | undefined;
      if (typeof fn === 'function') fn(action);
    } catch {
      // ignore
    }
  };
  const clean = (v: string) => String(v ?? '').replace(/\s+/g, ' ').trim();
  const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const cssEsc = (v: string) => (window.CSS && CSS.escape ? CSS.escape(v) : v.replace(/([^a-zA-Z0-9_-])/g, '\\$1'));
  const INTERACTIVE =
    'a,button,input,select,textarea,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=menuitem],[contenteditable=true]';
  const NON_TEXT_TYPES = ['checkbox', 'radio', 'submit', 'button', 'reset', 'file', 'range', 'color', 'hidden'];

  const unique = (sel: string): boolean => {
    try {
      return sel !== '' && document.querySelectorAll(sel).length === 1;
    } catch {
      return false;
    }
  };
  // Build a full path with nth-of-type at every level, anchored at body, so
  // repeated buttons (for example several "Add to cart" buttons) stay distinct
  // even in deeply nested layouts.
  const pathFor = (el: HTMLElement): string => {
    const parts: string[] = [];
    let cur: HTMLElement | null = el;
    let guard = 0;
    while (cur && cur.nodeType === 1) {
      const tag = cur.tagName.toLowerCase();
      if (cur === document.body || cur === document.documentElement) {
        parts.unshift(tag);
        break;
      }
      if (cur.id && unique(`#${cssEsc(cur.id)}`)) {
        parts.unshift(`#${cssEsc(cur.id)}`);
        break;
      }
      const node: HTMLElement = cur;
      const parentNode: HTMLElement | null = node.parentElement;
      if (!parentNode) {
        parts.unshift(tag);
        break;
      }
      const sameTag = (Array.from(parentNode.children) as HTMLElement[]).filter((c) => c.tagName === node.tagName);
      parts.unshift(`${tag}:nth-of-type(${sameTag.indexOf(node) + 1})`);
      cur = parentNode;
      guard++;
      if (guard > 256) break;
    }
    return parts.join(' > ');
  };
  const selectorFor = (el: HTMLElement): string => {
    const tag = el.tagName.toLowerCase();
    const id = el.id;
    const testid = el.getAttribute('data-testid');
    const fieldName = el.getAttribute('name');
    const aria = el.getAttribute('aria-label');
    const placeholder = (el as HTMLInputElement).placeholder;
    const inner = clean(el.innerText || '').slice(0, 60);
    const href = el.getAttribute('href');
    if (id && unique(`#${cssEsc(id)}`)) return `#${cssEsc(id)}`;
    const candidates: string[] = [];
    if (testid) candidates.push(`[data-testid="${esc(testid)}"]`);
    if (fieldName) candidates.push(`${tag}[name="${esc(fieldName)}"]`);
    if (aria) candidates.push(`${tag}[aria-label="${esc(aria)}"]`);
    if (placeholder) candidates.push(`${tag}[placeholder="${esc(placeholder)}"]`);
    if ((tag === 'button' || tag === 'a') && inner) candidates.push(`${tag}:has-text("${esc(inner)}")`);
    if (tag === 'a' && href) candidates.push(`a[href="${esc(href)}"]`);
    const short = candidates.find(unique);
    if (short) return short;
    return pathFor(el);
  };

  document.addEventListener(
    'click',
    (ev) => {
      const target = ev.target as Element | null;
      const el = target && target.closest ? (target.closest(INTERACTIVE) as HTMLElement | null) : null;
      if (!el) return;
      const tag = el.tagName.toLowerCase();
      if (tag === 'input') {
        const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
        if (!NON_TEXT_TYPES.includes(type)) return;
      }
      if (tag === 'textarea' || tag === 'select') return;
      send({ type: 'click', selector: selectorFor(el) });
    },
    true,
  );

  // Enter can submit a form before the browser emits change. Capture the
  // committed value first and ignore the subsequent duplicate change.
  const submitted = new WeakMap<HTMLElement, string>();
  document.addEventListener(
    'change',
    (ev) => {
      const el = ev.target as HTMLElement | null;
      if (!el || !el.tagName) return;
      const tag = el.tagName.toLowerCase();
      const prior = submitted.get(el);
      submitted.delete(el);
      if (prior !== undefined && prior === (el as HTMLInputElement).value) return;
      if (tag === 'input') {
        const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
        if (type === 'file') {
          const picked = (el as HTMLInputElement).files;
          if (picked && picked.length > 0) send({ type: 'upload', selector: selectorFor(el), value: picked[0].name });
          return;
        }
        if (NON_TEXT_TYPES.includes(type)) return;
        send({ type: 'fill', selector: selectorFor(el), value: (el as HTMLInputElement).value });
      } else if (tag === 'textarea') {
        send({ type: 'fill', selector: selectorFor(el), value: (el as HTMLTextAreaElement).value });
      } else if (tag === 'select') {
        send({ type: 'select', selector: selectorFor(el), value: (el as HTMLSelectElement).value });
      }
    },
    true,
  );

  // HTML5 drag and drop: remember the dragged element, then report the drop target.
  let dragSource: HTMLElement | null = null;
  document.addEventListener(
    'dragstart',
    (ev) => {
      const target = ev.target as Element | null;
      if (!target || !target.closest) return;
      dragSource = (target.closest('[draggable="true"], [draggable=""], [draggable]') as HTMLElement | null) ?? null;
    },
    true,
  );
  document.addEventListener(
    'drop',
    (ev) => {
      const target = ev.target as Element | null;
      if (!dragSource || !target || !target.closest) return;
      const zone = target.closest('*') as HTMLElement | null;
      if (!zone || dragSource === zone || dragSource.contains(zone)) return;
      send({ type: 'drag', selector: selectorFor(dragSource), value: selectorFor(zone) });
      dragSource = null;
    },
    true,
  );

  document.addEventListener(
    'keydown',
    (ev) => {
      if (ev.key !== 'Enter' || ev.isComposing) return;
      const el = ev.target as HTMLElement | null;
      if (!el || !el.tagName) return;
      const tag = el.tagName.toLowerCase();
      if (tag !== 'input' && tag !== 'textarea') return;
      const selector = selectorFor(el);
      const field = el as HTMLInputElement | HTMLTextAreaElement;
      if (tag === 'input' && !NON_TEXT_TYPES.includes(field.type)) {
        if (submitted.get(el) !== field.value) send({ type: 'fill', selector, value: field.value });
        submitted.set(el, field.value);
      }
      send({ type: 'press', selector, value: 'Enter' });
    },
    true,
  );
}

/**
 * Record a web flow in a real browser and save it as a YAML test.
 * Default mode opens a visible browser window. Stop with Ctrl+C, by closing the
 * window, or after --duration seconds. With --cdp, attach to a running browser.
 */
export async function recordFlow(opts: RecordOptions): Promise<RecordResult> {
  const cwd = opts.cwd ?? process.cwd();
  if (opts.out) {
    assertYamlOutput(opts.out);
    // Refuse to replace an existing test before opening a browser.
    const earlyOut = path.resolve(cwd, opts.out);
    if (fs.existsSync(earlyOut)) {
      throw new Error(`File already exists: ${path.relative(cwd, earlyOut) || earlyOut}. Choose another --out file name or delete the old file first.`);
    }
  }
  const target = resolveTargetUrl(opts.url, cwd) ?? opts.url;
  const actions: RecordedAction[] = [];
  let browser: import('playwright').Browser | undefined;
  let page: import('playwright').Page | undefined;
  let pageTitle = '';
  let stopped = false;
  let stopResolve: () => void = () => {};
  const stoppedPromise = new Promise<void>((resolve) => {
    stopResolve = resolve;
  });
  const stop = () => {
    if (stopped) return;
    stopped = true;
    stopResolve();
  };
  const duration = opts.durationSec && opts.durationSec > 0 ? opts.durationSec : opts.headless && !opts.cdp ? 15 : undefined;
  let timer: NodeJS.Timeout | undefined;
  const onSignal = () => stop();
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    const pw = await import('playwright');
    if (opts.cdp) {
      browser = await pw.chromium.connectOverCDP(opts.cdp);
      const context = browser.contexts()[0] ?? (await browser.newContext());
      page = context.pages()[0] ?? (await context.newPage());
    } else {
      browser = await pw.chromium.launch({ headless: !!opts.headless });
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      page = await context.newPage();
    }

    await page.exposeFunction('__ruviRecord', (action: RecordedAction) => {
      if (!action || !action.selector || actions.length >= 300) return;
      actions.push(action);
      opts.onAction?.(action, actions.length);
    });

    // Navigation creates a fresh document. Install before its scripts run, on every visit.
    await page.addInitScript(installRecorderInPage);
    await page.goto(target, { waitUntil: 'load', timeout: 30_000 });
    pageTitle = await page.title().catch(() => '');
    page.on('close', () => stop());

    if (duration) timer = setTimeout(stop, duration * 1000);
    await stoppedPromise;
    if (page && !page.isClosed()) pageTitle = await page.title().catch(() => pageTitle);
  } finally {
    if (timer) clearTimeout(timer);
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    if (browser) {
      try {
        await browser.close();
      } catch {
        // closing an attached browser may fail; the recording is already captured
      }
    }
  }

  const steps = actionsToSteps(actions);
  const title = (opts.name ?? '').trim() || `Recorded flow — ${pageTitle || 'web'}`;
  // Store a resolved URL (relative paths become absolute) so the test works from any folder.
  const targetUrlValue = /^[a-z][a-z0-9+.-]*:/i.test(opts.url) ? opts.url : path.resolve(cwd, opts.url);
  const yamlText = stringify({
    name: title,
    platform: 'web',
    target: { url: targetUrlValue },
    steps: steps.map(stepToYaml),
  });

  let outFile: string;
  if (opts.out) {
    outFile = path.resolve(cwd, opts.out);
  } else {
    const dir = defaultTestsDir(cwd);
    fs.mkdirSync(dir, { recursive: true });
    const base = slugify(title);
    outFile = path.join(dir, `${base}.yaml`);
    let n = 2;
    while (fs.existsSync(outFile)) {
      outFile = path.join(dir, `${base}-${n}.yaml`);
      n++;
    }
  }

  if (fs.existsSync(outFile)) {
    throw new Error(`File already exists: ${path.relative(cwd, outFile) || outFile}. Choose another --out name or delete the old file first.`);
  }
  parseSpec(yamlText, outFile);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, yamlText);
  return { file: path.relative(cwd, outFile) || outFile, name: title, steps, actions };
}
