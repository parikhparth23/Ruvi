import crypto from 'node:crypto';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright';
import { isHttpUrl } from '../core/security.js';
import { errorMessage } from '../drivers/util.js';

/**
 * Live pages for the point-and-click builder in /editor.
 * The server opens the page in a headless browser, returns a screenshot with
 * the boxes of interactive elements, and can click or type on the page so the
 * author can build a flow step by step.
 */

export interface EditorElement {
  selector: string;
  tag: string;
  role: string;
  name: string;
  text: string;
  box: { x: number; y: number; width: number; height: number };
}

export interface EditorSnapshot {
  url: string;
  title: string;
  viewport: { width: number; height: number };
  screenshot: string;
  elements: EditorElement[];
}

export interface EditorActInput {
  action?: string;
  selector?: string;
  text?: string;
  value?: string;
  live?: boolean;
}

interface Session {
  id: string;
  browser: Browser;
  context: BrowserContext;
  page: Page;
  createdAt: number;
}

const VIEWPORT = { width: 1280, height: 800 };
const MAX_SESSIONS = 4;
const IDLE_MS = 15 * 60 * 1000;

function resolveUrl(url: string): string {
  const u = url.trim();
  if (!u) throw new Error('Enter a page URL first, for example http://localhost:3000 or https://example.com.');
  if (!isHttpUrl(u)) throw new Error('Only http:// and https:// URLs are allowed.');
  return u;
}

function yamlString(v: string): string {
  return JSON.stringify(v);
}

async function snapshotOf(page: Page): Promise<EditorSnapshot> {
  const data = await page.evaluate(() => {
    const clean = (v: string | null | undefined, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
    const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const uniqueSelector = (sel: string): boolean => {
      try {
        return sel !== '' && document.querySelectorAll(sel).length === 1;
      } catch {
        return false;
      }
    };
    const buildPath = (start: HTMLElement): string => {
      const parts: string[] = [];
      let cur: HTMLElement | null = start;
      while (cur) {
        if (cur.id && uniqueSelector('#' + CSS.escape(cur.id))) {
          parts.unshift('#' + CSS.escape(cur.id));
          break;
        }
        let part = cur.tagName.toLowerCase();
        const parentNode: HTMLElement | null = cur.parentElement;
        if (parentNode) {
          const sameTag = (Array.from(parentNode.children) as HTMLElement[]).filter((c) => c.tagName === cur!.tagName);
          part += `:nth-of-type(${sameTag.indexOf(cur) + 1})`;
        }
        parts.unshift(part);
        cur = parentNode;
      }
      const selector = parts.join(' > ');
      return uniqueSelector(selector) ? selector : '';
    };
    const nodes = Array.from(
      document.querySelectorAll(
        'a,button,input,select,textarea,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=menuitem],[role=combobox],[contenteditable=true]',
      ),
    );
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const out: Array<{
      selector: string;
      tag: string;
      role: string;
      name: string;
      text: string;
      box: { x: number; y: number; width: number; height: number };
    }> = [];
    const seen = new Set<string>();
    for (const node of nodes) {
      const el = node as HTMLElement;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      if (rect.width < 2 || rect.height < 2 || style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue;
      if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= vh || rect.left >= vw) continue;
      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (tag === 'input' && (type === 'hidden' || type === 'file')) continue;
      const id = el.id;
      const testid = el.getAttribute('data-testid');
      const fieldName = el.getAttribute('name');
      const aria = el.getAttribute('aria-label');
      const placeholder = (el as HTMLInputElement).placeholder;
      const href = el.getAttribute('href');
      const inner = clean(el.innerText, 60);
      let selector = '';
      if (id && document.querySelectorAll(`#${CSS.escape(id)}`).length === 1) selector = `#${CSS.escape(id)}`;
      else {
        const candidates: string[] = [];
        if (testid) candidates.push(`[data-testid="${esc(testid)}"]`);
        if (fieldName) candidates.push(`${tag}[name="${esc(fieldName)}"]`);
        if (aria) candidates.push(`${tag}[aria-label="${esc(aria)}"]`);
        if (placeholder) candidates.push(`${tag}[placeholder="${esc(placeholder)}"]`);
        if (tag === 'a' && href) candidates.push(`a[href="${esc(href)}"]`);
        selector = candidates.find(uniqueSelector) ?? buildPath(el);
      }
      if (!selector || seen.has(selector)) continue;
      seen.add(selector);
      const role = tag === 'input' || tag === 'textarea' ? `${tag}${type ? `[${type}]` : ''}` : tag;
      const name = clean(aria || placeholder || inner || (el as HTMLInputElement).value || el.getAttribute('title') || el.getAttribute('alt') || fieldName || '', 60) || tag;
      const text = clean(inner || aria || placeholder || '', 80);
      out.push({
        selector,
        tag,
        role,
        name,
        text,
        box: { x: Math.max(0, rect.left), y: Math.max(0, rect.top), width: Math.round(rect.width), height: Math.round(rect.height) },
      });
    }
    return { title: document.title, url: window.location.href, viewport: { width: vw, height: vh }, elements: out };
  });
  const shot = await page.screenshot({ type: 'jpeg', quality: 72 });
  return { ...data, elements: data.elements.slice(0, 160), screenshot: `data:image/jpeg;base64,${shot.toString('base64')}` };
}

export class EditorSessions {
  private sessions = new Map<string, Session>();

  private sweep(): void {
    const now = Date.now();
    for (const [id, s] of this.sessions) {
      if (now - s.createdAt > IDLE_MS) {
        this.sessions.delete(id);
        void s.browser.close().catch(() => {});
      }
    }
  }

  async open(url: string, _baseDir: string): Promise<{ id: string; snapshot: EditorSnapshot }> {
    this.sweep();
    if (this.sessions.size >= MAX_SESSIONS) throw new Error('Too many open live pages. Close one first.');
    const target = resolveUrl(url);
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: VIEWPORT });
      const page = await context.newPage();
      await page.goto(target, { waitUntil: 'load', timeout: 25_000 });
      const id = crypto.randomBytes(8).toString('hex');
      this.sessions.set(id, { id, browser, context, page, createdAt: Date.now() });
      return { id, snapshot: await snapshotOf(page) };
    } catch (err) {
      await browser.close().catch(() => {});
      throw new Error(`Cannot open the page: ${errorMessage(err).split('\n')[0].slice(0, 200)}`);
    }
  }

  private get(id: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new Error('The live page is closed. Press "Open live page" again.');
    s.createdAt = Date.now();
    return s;
  }

  async snapshot(id: string): Promise<EditorSnapshot> {
    const s = this.get(id);
    return await snapshotOf(s.page);
  }

  async act(id: string, input: EditorActInput): Promise<{ step: string; snapshot?: EditorSnapshot }> {
    const action = String(input.action ?? '');
    const selector = String(input.selector ?? '');
    const s = this.get(id);
    const page = s.page;

    if (action === 'click') {
      if (!selector) throw new Error('No element selected.');
      const step = `- click: ${yamlString(selector)}`;
      if (!input.live) return { step };
      await page.locator(selector).click({ timeout: 5000 });
      await page.waitForLoadState('load', { timeout: 4000 }).catch(() => {});
      await page.waitForTimeout(250);
      return { step, snapshot: await snapshotOf(page) };
    }
    if (action === 'fill') {
      if (!selector) throw new Error('No element selected.');
      const value = String(input.value ?? '');
      if (!value) throw new Error('Type the text to fill in the "Value" box first.');
      const step = `- fill: { selector: ${yamlString(selector)}, value: ${yamlString(value)} }`;
      if (!input.live) return { step };
      await page.locator(selector).fill(value, { timeout: 5000 });
      await page.waitForTimeout(150);
      return { step, snapshot: await snapshotOf(page) };
    }
    if (action === 'select') {
      if (!selector) throw new Error('No element selected.');
      const value = String(input.value ?? '');
      if (!value) throw new Error('Type the option value (for example DE) in the "Value" box for a select step.');
      const step = `- select: { selector: ${yamlString(selector)}, value: ${yamlString(value)} }`;
      if (!input.live) return { step };
      await page.locator(selector).selectOption(value, { timeout: 5000 });
      await page.waitForTimeout(150);
      return { step, snapshot: await snapshotOf(page) };
    }
    if (action === 'expectVisible') {
      if (!selector) throw new Error('No element selected.');
      const step = `- expectVisible: ${yamlString(selector)}`;
      if (input.live) await page.locator(selector).waitFor({ state: 'visible', timeout: 5000 });
      return { step };
    }
    if (action === 'expectText') {
      const text = String(input.value || input.text || '').trim();
      if (!text) throw new Error('This element has no text. Type the text to expect in the "Value" box.');
      const step = `- expectText: ${yamlString(text)}`;
      if (!input.live) return { step };
      await page.getByText(text, { exact: false }).first().waitFor({ state: 'visible', timeout: 5000 });
      return { step };
    }
    throw new Error('Unknown builder action.');
  }

  async close(id: string): Promise<void> {
    const s = this.sessions.get(id);
    if (!s) return;
    this.sessions.delete(id);
    await s.browser.close().catch(() => {});
  }

  async closeAll(): Promise<void> {
    const all = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.all(all.map((s) => s.browser.close().catch(() => {})));
  }

  count(): number {
    return this.sessions.size;
  }
}
