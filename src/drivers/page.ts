import fs from 'node:fs';
import path from 'node:path';
import { chatJson, recordAiCall, resolveAiConfig } from '../core/ai.js';
import { auditAccessibility, type A11yIssue, type A11yOptions } from '../core/a11y.js';
import { checkI18nText, type I18nIssue, type I18nRequest } from '../core/i18n.js';
import { knowledgeSection } from '../core/knowledge.js';
import { memorySection } from '../core/memory.js';
import { chromiumThrottle, RESET_THROTTLE } from '../core/network.js';
import { readPerformance, type PerformanceMetrics } from '../core/performance.js';
import type { AppSnapshot, HealInfo, Platform, TargetConfig, VisualClip } from '../core/types.js';
import type { Driver, DriverContext, MockRule, NetworkConditions } from './base.js';
import { errorMessage, loadMidscene, resolveExistingPath, resolveTargetUrl } from './util.js';

type Playwright = typeof import('playwright');
type Page = import('playwright').Page;
type Browser = import('playwright').Browser;
type BrowserContext = import('playwright').BrowserContext;
type ElectronApplication = import('playwright').ElectronApplication;

/**
 * Web and Electron driver.
 * - Deterministic steps use Playwright directly.
 * - AI steps use Midscene's PlaywrightAgent on the same page.
 * - Optional video recording (WebM) and AI selector healing.
 */
export class PageDriver implements Driver {
  readonly platform: Platform;
  private pw?: Playwright;
  private browser?: Browser;
  private context?: BrowserContext;
  private electronApp?: ElectronApplication;
  private page?: Page;
  private agent?: Record<string, any>;
  private specDir = '';
  private ctx!: DriverContext;
  private traceStarted = false;
  private mocks: Array<{ pattern: RegExp; handler: (route: import('playwright').Route) => Promise<void> }> = [];
  private cdp?: import('playwright').CDPSession;

  constructor(platform: 'web' | 'electron') {
    this.platform = platform;
  }

  hasAi(): boolean {
    return true;
  }

  async init(target: TargetConfig, specDir: string, ctx: DriverContext): Promise<void> {
    this.cdp = undefined;
    this.specDir = specDir;
    this.ctx = ctx;
    this.pw = await import('playwright');
    const viewport = target.viewport ?? { width: 1280, height: 800 };
    const videoDir = path.join(ctx.artifactsDir, '.video');

    if (this.platform === 'web') {
      const browserName = ctx.browser ?? 'chromium';
      this.browser = await this.pw[browserName].launch({ headless: !ctx.headed });
      this.context = await this.browser.newContext({
        viewport,
        ...(ctx.locale ? { locale: ctx.locale } : {}),
        ...(ctx.timezoneId ? { timezoneId: ctx.timezoneId } : {}),
        ...(ctx.video ? { recordVideo: { dir: videoDir, size: viewport } } : {}),
      });
      if (ctx.trace) {
        await this.context.tracing.start({ screenshots: true, snapshots: true, sources: true });
        this.traceStarted = true;
      }
      this.page = await this.context.newPage();
      this.attachLogs(this.page);

      const url = resolveTargetUrl(target.url, specDir);
      if (url) {
        await this.page.goto(url, { waitUntil: 'load', timeout: ctx.timeoutMs });
        ctx.onLog(`opened ${url}`);
      }
      return;
    }

    // Electron
    const exe = target.executable ?? target.appPath;
    const resolved = resolveExistingPath(exe, specDir, 'Electron "executable"');
    const launchOptions: Record<string, any> = {
      args: target.args ?? [],
      timeout: ctx.timeoutMs,
    };
    if (fs.statSync(resolved).isDirectory()) {
      launchOptions.args = [resolved, ...(target.args ?? [])];
    } else {
      launchOptions.executablePath = resolved;
    }
    if (ctx.video) launchOptions.recordVideo = { dir: videoDir, size: viewport };
    this.electronApp = await this.pw._electron.launch(launchOptions);
    this.context = this.electronApp.context();
    this.page = await this.electronApp.firstWindow({ timeout: ctx.timeoutMs });
    this.attachLogs(this.page);
    ctx.onLog(`launched Electron app ${resolved}`);
  }

  private attachLogs(page: Page): void {
    page.on('pageerror', (err) => this.ctx.onLog(`page error: ${errorMessage(err)}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') this.ctx.onLog(`console error: ${msg.text()}`);
    });
  }

  private needPage(): Page {
    if (!this.page) throw new Error('The page is not open.');
    return this.page;
  }

  private async getAgent(signal: AbortSignal): Promise<Record<string, any>> {
    if (!this.agent) {
      const mod = await loadMidscene<Record<string, any>>('@midscene/web');
      signal.throwIfAborted();
      const Ctor = mod.PlaywrightAgent ?? mod.default?.PlaywrightAgent ?? mod.default;
      if (typeof Ctor !== 'function') {
        throw new Error('Cannot find PlaywrightAgent in @midscene/web/playwright.');
      }
      const AgentCtor = Ctor as new (page: Page, opts?: Record<string, any>) => Record<string, any>;
      // No AI action cache: every run must execute the step on the real page.
      this.agent = new AgentCtor(this.needPage(), {});
    }
    return this.agent;
  }

  private async stopTrace(): Promise<void> {
    if (!this.traceStarted || !this.context) return;
    this.traceStarted = false;
    try {
      await this.context.tracing.stop({ path: path.join(this.ctx.artifactsDir, 'trace.zip') });
    } catch {
      // trace is best-effort
    }
  }

  async close(): Promise<void> {
    await this.stopTrace();
    // Save the recorded video before the page and context close.
    if (this.ctx?.video) {
      try {
        const video = this.page?.video?.();
        if (video) {
          await this.page?.close().catch(() => {});
          const target = path.join(this.ctx.artifactsDir, 'video.webm');
          await video.saveAs(target);
          await video.delete().catch(() => {});
        }
      } catch {
        // video is best-effort
      }
      try {
        fs.rmSync(path.join(this.ctx.artifactsDir, '.video'), { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
    try {
      await this.agent?.destroy?.();
    } catch {
      // ignore cleanup errors
    }
    try {
      await this.electronApp?.close();
    } catch {
      // ignore cleanup errors
    }
    try {
      await this.browser?.close();
    } catch {
      // ignore cleanup errors
    }
  }

  async screenshot(): Promise<Buffer | undefined> {
    if (!this.page) return undefined;
    try {
      return await this.page.screenshot({ type: 'png' });
    } catch {
      return undefined;
    }
  }

  async snapshot(): Promise<AppSnapshot | undefined> {
    if (!this.page) return undefined;
    try {
      return await this.page.evaluate(() => {
        const clean = (v: string | null | undefined, max: number) =>
          String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
        const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        const text = clean(document.body?.innerText ?? '', 7000);
        const nodes = Array.from(
          document.querySelectorAll(
            'a,button,input,select,textarea,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio],[role=menuitem],[role=combobox],[contenteditable=true]',
          ),
        );
        const elements: Array<{ selector: string; role: string; name: string; visible: boolean }> = [];
        for (const node of nodes) {
          const el = node as HTMLElement;
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          const visible =
            rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
          const tag = el.tagName.toLowerCase();
          const type = (el.getAttribute('type') || '').toLowerCase();
          const name =
            clean(
              el.getAttribute('aria-label') ||
                (el as HTMLInputElement).placeholder ||
                el.innerText ||
                (el as HTMLInputElement).value ||
                el.getAttribute('title') ||
                el.getAttribute('alt') ||
                el.getAttribute('name') ||
                '',
              64,
            ) || tag;
          const role = tag === 'input' || tag === 'textarea' ? `${tag}${type ? `[${type}]` : ''}` : tag;
          const id = el.id;
          const testid = el.getAttribute('data-testid');
          const fieldName = el.getAttribute('name');
          const aria = el.getAttribute('aria-label');
          const placeholder = (el as HTMLInputElement).placeholder;
          const href = el.getAttribute('href');
          const inner = clean(el.innerText, 60);
          const label = aria || inner;
          const uniqueSelector = (sel: string): boolean => {
            try {
              return sel !== '' && document.querySelectorAll(sel).length === 1;
            } catch {
              return false;
            }
          };
          const nthPath = (node: HTMLElement): string => {
            const parts: string[] = [];
            let cur: HTMLElement | null = node;
            // Include enough ancestors to distinguish repeated controls in deeply nested lists.
            while (cur && cur.nodeType === 1) {
              if (cur.id && uniqueSelector(`#${CSS.escape(cur.id)}`)) {
                parts.unshift(`#${CSS.escape(cur.id)}`);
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
            return parts.join(' > ');
          };
          let selector = '';
          if (id && document.querySelectorAll(`#${CSS.escape(id)}`).length === 1) {
            selector = `#${CSS.escape(id)}`;
          } else {
            const candidates: string[] = [];
            if (testid) candidates.push(`[data-testid="${esc(testid)}"]`);
            if (fieldName) candidates.push(`${tag}[name="${esc(fieldName)}"]`);
            if (aria) candidates.push(`${tag}[aria-label="${esc(aria)}"]`);
            if (placeholder) candidates.push(`${tag}[placeholder="${esc(placeholder)}"]`);
            if (tag === 'a' && href) candidates.push(`a[href="${esc(href)}"]`);
            selector = candidates.find(uniqueSelector) ?? nthPath(el);
          }
          elements.push({ selector, role, name: label || name, visible });
        }
        // Prefer visible elements, keep the list compact.
        const ordered = elements.filter((e) => e.visible).concat(elements.filter((e) => !e.visible));
        return {
          title: document.title,
          url: window.location.href,
          text,
          elements: ordered.slice(0, 140).map(({ selector, role, name }) => ({ selector, role, name })),
        };
      });
    } catch {
      return undefined;
    }
  }

  async heal(kind: string, selector: string, error: string): Promise<HealInfo | undefined> {
    const cfg = await resolveAiConfig();
    if (!cfg) return undefined;
    const snap = await this.snapshot();
    if (!snap || snap.elements.length === 0) return undefined;
    const candidates = snap.elements
      .map((e) => `${e.selector} | ${e.role} | ${e.name}`)
      .join('\n')
      .slice(0, 6000);
    const prompt = `A UI test step failed and its selector is likely broken.
Step kind: ${kind}
Old selector: ${selector}
Error: ${error.slice(0, 300)}
Page: ${snap.title} — ${snap.url}${knowledgeSection(process.cwd())}${memorySection(process.cwd())}

Candidate elements (selector | role | name):
${candidates}

Choose the candidate that best matches what the old selector or the page should do for this step. Reply as JSON:
{"selector": "<one candidate selector>", "reason": "<short reason>", "confidence": 0.0}`;
    try {
      const res = await chatJson<{ selector?: string; reason?: string }>(cfg, [
        { role: 'system', content: 'You repair broken UI test selectors. Reply with JSON only.' },
        { role: 'user', content: prompt },
      ]);
      const next = (res.selector ?? '').trim();
      if (!next || next === selector) return undefined;
      const locator = this.needPage().locator(next).first();
      if ((await locator.count()) === 0) return undefined;
      if (!(await locator.isVisible().catch(() => false))) return undefined;
      return { from: selector, to: next, reason: res.reason };
    } catch {
      return undefined;
    }
  }

  async goto(url: string): Promise<void> {
    const page = this.needPage();
    const current = page.url();
    // Browser links resolve from the live document, including redirects. Local
    // fixture paths keep their spec-relative meaning, as they do at startup.
    const target = /^https?:\/\//i.test(current) || (/^file:/i.test(current) && /^[?#]/.test(url))
      ? new URL(url, current).href
      : resolveTargetUrl(url, this.specDir) ?? url;
    await page.goto(target, { waitUntil: 'load', timeout: this.ctx.timeoutMs });
  }

  async click(selector: string): Promise<void> {
    await this.needPage().locator(selector).first().click({ timeout: this.ctx.timeoutMs });
  }

  async fill(selector: string, value: string): Promise<void> {
    await this.needPage().locator(selector).first().fill(value, { timeout: this.ctx.timeoutMs });
  }

  async select(selector: string, value: string): Promise<void> {
    await this.needPage().locator(selector).first().selectOption(value, { timeout: this.ctx.timeoutMs });
  }

  async upload(selector: string, files: string[]): Promise<void> {
    const resolved = files.map((f) => path.resolve(this.specDir, f));
    for (const file of resolved) {
      if (!fs.existsSync(file)) throw new Error(`Upload file not found: ${file}`);
    }
    await this.needPage().locator(selector).first().setInputFiles(resolved, { timeout: this.ctx.timeoutMs });
  }

  async mock(rule: MockRule): Promise<void> {
    if (!this.context) throw new Error('The browser context is not open.');
    const escaped = rule.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*');
    const pattern = new RegExp(escaped, 'i');
    const handler = async (route: import('playwright').Route): Promise<void> => {
      const request = route.request();
      if (rule.method && request.method().toUpperCase() !== rule.method.toUpperCase()) {
        await route.fallback();
        return;
      }
      if (!pattern.test(request.url())) {
        await route.fallback();
        return;
      }
      if (rule.abort) {
        await route.abort();
        return;
      }
      if (rule.delayMs && rule.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, rule.delayMs));
      }
      const headers: Record<string, string> = { ...(rule.headers ?? {}) };
      let body = rule.body ?? '';
      if (rule.json !== undefined) {
        body = JSON.stringify(rule.json);
        if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) {
          headers['content-type'] = 'application/json';
        }
      }
      await route.fulfill({ status: rule.status ?? 200, headers, body });
    };
    await this.context.route(pattern, handler);
    this.mocks.push({ pattern, handler });
  }

  async unmock(url?: string): Promise<void> {
    if (!this.context) return;
    if (url === undefined) {
      await this.context.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
      this.mocks = [];
      return;
    }
    const needle = url.toLowerCase();
    const keep: typeof this.mocks = [];
    for (const entry of this.mocks) {
      if (entry.pattern.test(url) || needle.includes(entry.pattern.source.toLowerCase())) {
        await this.context.unroute(entry.pattern, entry.handler).catch(() => {});
      } else {
        keep.push(entry);
      }
    }
    this.mocks = keep;
  }

  async network(conditions: NetworkConditions): Promise<void> {
    const context = this.context;
    if (!context) throw new Error('The browser context is not open.');
    const offline = !!conditions.offline;
    const throttle = chromiumThrottle(conditions);

    // Reset page-specific limits before restoring context-wide connectivity.
    // A detached session must fail the step instead of reporting a false reset.
    if (!throttle) {
      if (this.cdp) {
        await this.cdp.send('Network.emulateNetworkConditions', RESET_THROTTLE);
      }
      await context.setOffline(offline);
      return;
    }

    if (this.platform !== 'web' || (this.ctx.browser && this.ctx.browser !== 'chromium')) {
      throw new Error('Network latency and speed limits are only supported on chromium web tests. Use offline: true for other browsers.');
    }
    await context.setOffline(false);
    if (!this.cdp) {
      this.cdp = await context.newCDPSession(this.needPage());
      await this.cdp.send('Network.enable');
    }
    await this.cdp.send('Network.emulateNetworkConditions', throttle);
  }

  async a11yAudit(options?: A11yOptions): Promise<A11yIssue[]> {
    return await auditAccessibility(this.needPage(), options);
  }

  async i18nAudit(request: I18nRequest): Promise<I18nIssue[]> {
    const page = await this.needPage().evaluate(() => ({
      lang: document.documentElement.getAttribute('lang') ?? '',
      dir: window.getComputedStyle(document.body ?? document.documentElement).direction,
      text: document.body?.innerText ?? '',
    }));
    return checkI18nText({ ...request, lang: page.lang, dir: page.dir, text: page.text });
  }

  async performance(): Promise<PerformanceMetrics> {
    return await readPerformance(this.needPage());
  }

  async pageState(): Promise<{ url: string; text: string } | undefined> {
    if (!this.page || this.page.isClosed()) return undefined;
    try {
      return await this.page.evaluate(() => ({
        url: location.href,
        text: String(document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 4000),
      }));
    } catch {
      return undefined;
    }
  }

  async drag(from: string, to: string): Promise<void> {
    const page = this.needPage();
    await page.locator(from).first().dragTo(page.locator(to).first(), { timeout: this.ctx.timeoutMs });
  }

  async download(selector: string): Promise<{ file: string; name: string }> {
    const page = this.needPage();
    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: this.ctx.timeoutMs }),
      this.click(selector),
    ]);
    const suggested = dl.suggestedFilename() || 'download.bin';
    const name = suggested.replace(/[^A-Za-z0-9._-]+/g, '_');
    const dir = path.join(this.ctx.artifactsDir, 'downloads');
    fs.mkdirSync(dir, { recursive: true });
    await dl.saveAs(path.join(dir, name));
    return { file: `artifacts/downloads/${name}`, name };
  }

  async visualScreenshot(opts: { mask?: string[]; clip?: VisualClip }): Promise<Buffer | undefined> {
    const page = this.needPage();
    const shotOpts: Record<string, unknown> = { type: 'png' };
    if (opts.clip) shotOpts.clip = opts.clip;
    const styles = opts.mask ?? [];
    if (styles.length === 0) return await page.screenshot(shotOpts as Parameters<Page['screenshot']>[0]);
    let handle: Awaited<ReturnType<Page['addStyleTag']>> | undefined;
    try {
      handle = await page.addStyleTag({ content: `${styles.join(', ')} { visibility: hidden !important; }` });
      return await page.screenshot(shotOpts as Parameters<Page['screenshot']>[0]);
    } finally {
      await handle?.evaluate((el) => (el as Element).remove()).catch(() => {});
    }
  }

  async press(key: string): Promise<void> {
    await this.needPage().keyboard.press(key);
  }

  private async waitForMatch(target: { text: string } | { selector: string }, state: 'visible' | 'hidden'): Promise<void> {
    const page = this.needPage();
    const ensureOpen = () => {
      if (page.isClosed()) throw new Error(`The page was closed before the ${state} check could finish.`);
    };
    ensureOpen();
    const locator = 'text' in target ? page.getByText(target.text, { exact: false }) : page.locator(target.selector);
    // Match *any* visible occurrence. A hidden duplicate before a visible item
    // must neither hide a match nor satisfy the negative assertion.
    await locator.filter({ visible: true }).first().waitFor({ state, timeout: this.ctx.timeoutMs });
    // Playwright can resolve a hidden wait when the document closes.
    ensureOpen();
  }

  async expectText(text: string): Promise<void> {
    await this.waitForMatch({ text }, 'visible');
  }

  async expectNotText(text: string): Promise<void> {
    await this.waitForMatch({ text }, 'hidden');
  }

  async expectVisible(selector: string): Promise<void> {
    await this.waitForMatch({ selector }, 'visible');
  }

  async expectHidden(selector: string): Promise<void> {
    await this.waitForMatch({ selector }, 'hidden');
  }

  private async runAiStep(
    kind: 'act' | 'tap' | 'input' | 'assert' | 'query',
    prompt: string,
    value?: string,
  ): Promise<unknown> {
    const timeoutMs = this.ctx?.timeoutMs ?? 15_000;
    const controller = new AbortController();
    const { signal } = controller;
    const invoke = async () => {
      const agent = await this.getAgent(signal);
      signal.throwIfAborted();
      const fn = agent[kind] ?? agent[`ai${kind[0].toUpperCase()}${kind.slice(1)}`];
      if (typeof fn !== 'function') throw new Error(`PlaywrightAgent has no ${kind}() method.`);
      if (kind === 'assert') return fn.call(agent, prompt, undefined, { abortSignal: signal });
      if (kind === 'input') return fn.call(agent, prompt, { value });
      if (kind === 'tap') return fn.call(agent, prompt);
      return fn.call(agent, prompt, { abortSignal: signal });
    };

    const aiStarted = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(`AI ${kind} step timed out after ${timeoutMs}ms.`);
        reject(error);
        controller.abort(error);
        // Some Midscene actions have no cancellation API. Retire the page
        // so a late model response cannot perform a click or type into it.
        void this.page?.close().catch(() => {});
      }, timeoutMs);
    });
    try {
      return await Promise.race([invoke(), deadline]);
    } finally {
      clearTimeout(timer!);
      recordAiCall({
        kind: `midscene-${kind}`,
        model: process.env.MIDSCENE_MODEL_NAME || process.env.OPENAI_MODEL || undefined,
        durationMs: Date.now() - aiStarted,
      });
    }
  }

  async aiAct(prompt: string): Promise<void> {
    await this.runAiStep('act', prompt);
  }

  async aiTap(prompt: string): Promise<void> {
    await this.runAiStep('tap', prompt);
  }

  async aiInput(prompt: string, value: string): Promise<void> {
    await this.runAiStep('input', prompt, value);
  }

  async aiAssert(prompt: string): Promise<void> {
    await this.runAiStep('assert', prompt);
  }

  async aiQuery(prompt: string): Promise<unknown> {
    return this.runAiStep('query', prompt);
  }
}

export function resolvePlaywrightRelative(specDir: string, p: string): string {
  return path.resolve(specDir, p);
}
