import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expandSpecCases, findTestFiles, loadSpec, describeStep } from './spec.js';
import { baselineFile } from './visual.js';
import { chromiumThrottle, RESET_THROTTLE } from './network.js';
import { resolveTargetUrl } from '../drivers/util.js';
import type { Step, TestSpec } from './types.js';

function screenshotSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'screenshot';
}

function escapeTemplate(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
}

function jsString(text: string, saved: Set<string>): string {
  if (!text.includes('{{')) return JSON.stringify(text);
  const re = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g;
  let out = '`';
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    out += escapeTemplate(text.slice(last, m.index));
    const name = m[1];
    if (!saved.has(name)) {
      throw new Error(`Cannot export template variable "{{${name}}}". Load the test with ruvi and use static values or a request "save" step.`);
    }
    out += '${vars[' + JSON.stringify(name) + ']}';
    last = re.lastIndex;
  }
  out += escapeTemplate(text.slice(last)) + '`';
  return out;
}

/** Interpolate string leaves before serializing JSON, so quotes and newlines in saved values stay data. */
function jsValue(value: unknown, saved: Set<string>): string {
  if (typeof value === 'string') return jsString(value, saved);
  if (Object.is(value, -0)) return '-0';
  if (Array.isArray(value)) return `[${value.map((item) => jsValue(item, saved)).join(', ')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${jsValue(v, saved)}`);
    return `{ ${entries.join(', ')} }`;
  }
  return JSON.stringify(value);
}

// Standalone counterpart of runner.jsonSubset. Playwright's toMatchObject accepts arrays
// as objects, including at nested paths, so check the container type before descending.
const jsonAssertion = `function expectJsonSubset(actual: unknown, expected: unknown, path = "$"): void {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) throw new Error(path + ": expected a JSON array");
    expect(actual, path).toHaveLength(expected.length);
    expected.forEach((value, i) => expectJsonSubset(actual[i], value, path + "[" + i + "]"));
  } else if (expected !== null && typeof expected === "object") {
    if (actual === null || typeof actual !== "object" || Array.isArray(actual)) {
      throw new Error(path + ": expected a JSON object");
    }
    for (const [key, value] of Object.entries(expected)) {
      const field = path + "." + key;
      if (!Object.prototype.hasOwnProperty.call(actual, key)) throw new Error(field + ": missing JSON field");
      expectJsonSubset((actual as Record<string, unknown>)[key], value, field);
    }
  } else {
    expect(actual, path).toBe(expected);
  }
}`;

function httpPayload(step: Extract<Step, { kind: 'request' | 'mock' }>, saved: Set<string>) {
  const headers = { ...step.headers };
  let body: string | undefined;
  if (step.json !== undefined) {
    if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json';
    body = `JSON.stringify(${jsValue(step.json, saved)})`;
  } else if (step.body !== undefined) {
    body = jsString(step.body, saved);
  }
  return { headers: jsValue(headers, saved), body };
}

/** Escape the resolved URL at registration time. Only * is a wildcard. */
function mockPattern(url: string, saved: Set<string>): string {
  return String.raw`new RegExp(${jsString(url, saved)}.split("*").map(part => part.replace(/[.+?^$(){}|[\]\\]/g, "\\$&")).join(".*"), "i")`;
}

function usesThrottling(spec: TestSpec): boolean {
  return [...(spec.before ?? []), ...spec.steps, ...(spec.after ?? [])]
    .some(step => step.kind === 'network' && chromiumThrottle(step));
}

function stepCode(step: Step, spec: TestSpec, saved: Set<string>): string[] {
  const str = (value: string) => jsString(value, saved);
  switch (step.kind) {
    case 'goto': {
      // PageDriver follows HTTP redirects, but local fixture paths are relative to the spec.
      const local = step.url.includes('{{')
        ? `new URL(url, ${JSON.stringify(pathToFileURL(path.resolve(spec.dir) + path.sep).href)}).href`
        : JSON.stringify(resolveTargetUrl(step.url, spec.dir));
      return [
        `const url = ${str(step.url)};`,
        'const current = page.url();',
        'const fromPage = /^https?:\\/\\//i.test(current) || (/^file:/i.test(current) && /^[?#]/.test(url));',
        `await page.goto(fromPage ? new URL(url, current).href : ${local});`,
      ];
    }
    case 'click':
      return [`await page.locator(${str(step.selector)}).first().click();`];
    case 'fill':
      return [`await page.locator(${str(step.selector)}).first().fill(${str(step.value)});`];
    case 'select':
      return [`await page.locator(${str(step.selector)}).first().selectOption(${str(step.value)});`];
    case 'upload': {
      const files = step.files.map((f) => JSON.stringify(path.resolve(spec.dir, f)));
      return [`await page.locator(${str(step.selector)}).first().setInputFiles([${files.join(', ')}]);`];
    }
    case 'download':
      return [
        `const [download] = await Promise.all([page.waitForEvent("download"), page.locator(${str(step.selector)}).first().click()]);`,
        `await download.saveAs(download.suggestedFilename());`,
      ];
    case 'drag':
      return [
        `await page.locator(${str(step.from)}).first().dragTo(page.locator(${str(step.to)}).first());`,
      ];
    case 'press':
      return [`await page.keyboard.press(${str(step.key)});`];
    case 'wait':
      return [`await page.waitForTimeout(${step.ms});`];
    case 'expectText':
      return [
        `await expect(page.getByText(${str(step.text)}, { exact: false }).filter({ visible: true }).first()).toBeVisible();`,
      ];
    case 'expectNotText':
      return [
        `await expect(page.getByText(${str(step.text)}, { exact: false }).filter({ visible: true })).toHaveCount(0);`,
      ];
    case 'expectVisible':
      return [`await expect(page.locator(${str(step.selector)}).filter({ visible: true }).first()).toBeVisible();`];
    case 'expectHidden':
      return [`await expect(page.locator(${str(step.selector)}).filter({ visible: true })).toHaveCount(0);`];
    case 'mock': {
      const lines: string[] = [];
      if (!step.abort) {
        // Capture the response now, even if a later request overwrites the same saved variable.
        const { headers, body } = httpPayload(step, saved);
        lines.push(`const response = { status: ${step.status ?? 200}, headers: ${headers}, body: ${body ?? '""'} };`);
      }
      lines.push(`await page.route(${mockPattern(step.url, saved)}, async (route) => {`);
      if (step.method) {
        lines.push(`  if (route.request().method() !== ${JSON.stringify(step.method)}) { await route.fallback(); return; }`);
      }
      if (step.abort) {
        lines.push('  await route.abort();');
      } else {
        if (step.delayMs) lines.push(`  await new Promise((resolve) => setTimeout(resolve, ${step.delayMs}));`);
        lines.push('  await route.fulfill(response);');
      }
      lines.push('});');
      return lines;
    }
    case 'unmock':
      if (!step.url) return ['await page.unrouteAll({ behavior: "ignoreErrors" });'];
      return [`await page.unroute(${mockPattern(step.url, saved)});`];
    case 'request': {
      const lines = [`const reqUrl = ${str(step.url)};`];
      // Requests run outside the page and always use the declared target, even after a redirect.
      if (/^https?:\/\//i.test(spec.target.url ?? '')) {
        lines.push(`const reqHref = /^https?:\\/\\//i.test(reqUrl) ? reqUrl : new URL(reqUrl, ${JSON.stringify(spec.target.url)}).href;`);
      } else {
        lines.push('if (!/^https?:\\/\\//i.test(reqUrl)) throw new Error("Relative requests require an http(s) target URL.");');
        lines.push('const reqHref = reqUrl;');
      }
      const { headers, body } = httpPayload(step, saved);
      const opts: string[] = [`method: ${JSON.stringify(step.method)}`, `headers: ${headers}`];
      if (body !== undefined) opts.push(`body: ${body}`);
      opts.push(`signal: AbortSignal.timeout(${step.timeoutMs ?? 15_000})`);
      lines.push(`const res = await fetch(reqHref, { ${opts.join(', ')} });`);
      lines.push('const bodyText = await res.text();');
      if (step.expectStatus === undefined) {
        lines.push('expect(res.status).toBeGreaterThanOrEqual(200);');
        lines.push('expect(res.status).toBeLessThan(300);');
      } else if (Array.isArray(step.expectStatus)) {
        lines.push(`expect([${step.expectStatus.join(', ')}]).toContain(res.status);`);
      } else {
        lines.push(`expect(res.status).toBe(${step.expectStatus});`);
      }
      if (step.expectBody !== undefined) {
        lines.push(`expect(bodyText).toContain(${str(step.expectBody)});`);
      }
      if (step.expectJson !== undefined) {
        lines.push('let parsedBody: unknown;');
        lines.push('try { parsedBody = JSON.parse(bodyText); } catch { throw new Error(`Response is not JSON: ${bodyText.slice(0, 200)}`); }');
        lines.push(`expectJsonSubset(parsedBody, ${jsValue(step.expectJson, saved)});`);
      }
      if (step.save) {
        lines.push('let savedValue: unknown = bodyText;');
        lines.push('try { savedValue = JSON.parse(bodyText); } catch { /* keep text */ }');
        lines.push(
          `vars[${JSON.stringify(step.save)}] = savedValue === null ? "" : typeof savedValue === "string" ? savedValue : JSON.stringify(savedValue);`,
        );
        saved.add(step.save);
      }
      return lines;
    }
    case 'network': {
      const throttle = chromiumThrottle(step);
      if (!throttle) {
        const reset = usesThrottling(spec)
          ? [`if (networkSession) await networkSession.send("Network.emulateNetworkConditions", ${JSON.stringify(RESET_THROTTLE)});`]
          : [];
        return [...reset, `await page.context().setOffline(${!!step.offline});`];
      }
      return [
        'await page.context().setOffline(false);',
        'if (!networkSession) {',
        '  networkSession = await page.context().newCDPSession(page);',
        '  await networkSession.send("Network.enable");',
        '}',
        `await networkSession.send("Network.emulateNetworkConditions", ${JSON.stringify(throttle)});`,
      ];
    }
    case 'performance': {
      const lines = [
        'const metrics = await page.evaluate(() => {',
        '  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;',
        '  const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];',
        '  const round = (n: number | undefined) => Math.max(0, Math.round(Number.isFinite(n) ? Number(n) : 0));',
        '  return {',
        '    loadMs: round(nav?.loadEventEnd ?? nav?.duration),',
        '    domContentLoadedMs: round(nav?.domContentLoadedEventEnd),',
        '    durationMs: round(nav?.duration),',
        '    requests: resources.length + 1,',
        '    transferBytes: resources.reduce((sum, r) => sum + (Number(r.transferSize) || 0), 0) + (Number(nav?.transferSize) || 0),',
        '  };',
        '});',
      ];
      const checks: Array<[string, number | undefined, string]> = [
        ['loadMs', step.maxLoadMs, 'load time'],
        ['domContentLoadedMs', step.maxDomContentLoadedMs, 'DOMContentLoaded'],
        ['durationMs', step.maxDurationMs, 'page timing duration'],
        ['requests', step.maxRequests, 'request count'],
        ['transferBytes', step.maxTransferBytes, 'transfer size'],
      ];
      for (const [key, max, label] of checks) {
        if (max !== undefined) lines.push(`expect(metrics.${key}, ${JSON.stringify(`${label} (ms or count)`)}).toBeLessThanOrEqual(${max});`);
      }
      return lines;
    }
    case 'visual': {
      const opts: string[] = [];
      const threshold = step.threshold ?? 0.1;
      // Match RUVI's pixelmatch color threshold and allowed pixel ratio.
      opts.push('threshold: 0.12');
      opts.push(`maxDiffPixelRatio: ${threshold / 100}`);
      if (step.clip) opts.push(`clip: ${JSON.stringify(step.clip)}`);
      const name = JSON.stringify(`${screenshotSlug(step.name)}.png`);
      const assertion = `await expect(page).toHaveScreenshot(${name}, { ${opts.join(', ')} });`;
      if (!step.mask?.length) return [assertion];
      // RUVI hides the elements without changing layout. Playwright's mask paints a pink rectangle.
      const css = `${step.mask.join(', ')} { visibility: hidden !important; }`;
      return [
        `const maskStyle = await page.addStyleTag({ content: ${str(css)} });`,
        'try {',
        `  ${assertion}`,
        '} finally {',
        '  await maskStyle.evaluate((element) => element.remove()).catch(() => {});',
        '}',
      ];
    }
    default:
      throw new Error(
        `Cannot export step "${step.kind}" (${describeStep(step)}). Playwright export supports deterministic steps only; replace AI, email, SMS, a11y, and module steps or run the test with RUVI.`,
      );
  }
}

function emitStep(step: Step, spec: TestSpec, saved: Set<string>, indent: string): string[] {
  const body = stepCode(step, spec, saved).map((line) => `${indent}  ${line}`);
  return [
    `${indent}await test.step(${JSON.stringify(describeStep(step))}, async () => {`,
    ...body,
    `${indent}});`,
  ];
}

function electronLaunchOptions(spec: TestSpec, c: TestSpec): Record<string, unknown> {
  const raw = c.target.executable ?? c.target.appPath;
  if (!raw) throw new Error(`Electron test "${spec.name}" needs target.executable (the path to the built app).`);
  const resolved = path.isAbsolute(raw) ? raw : path.resolve(spec.dir, raw);
  const args = c.target.args ?? [];
  const options: Record<string, unknown> = { timeout: spec.timeoutMs ?? 15_000 };
  if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
    options.args = [resolved, ...args];
  } else {
    options.executablePath = resolved;
    if (args.length > 0) options.args = args;
  }
  return options;
}

/** Convert one test spec to a standalone Playwright TypeScript test file. */
export function exportSpecToPlaywright(spec: TestSpec): string {
  if (spec.platform !== 'web' && spec.platform !== 'electron') {
    throw new Error(`Playwright export supports web and Electron tests only; "${spec.name}" uses platform "${spec.platform}".`);
  }
  const isElectron = spec.platform === 'electron';
  const cases = expandSpecCases(spec);
  const lines: string[] = [];
  lines.push('// Generated by RUVI. Run with: npx playwright test');
  lines.push(`// Source: ${path.basename(spec.file)}`);
  lines.push(
    isElectron
      ? "import { test, expect, _electron as electron } from '@playwright/test';"
      : "import { test, expect } from '@playwright/test';",
  );
  lines.push('');
  const useOpts: string[] = [];
  if (!isElectron && spec.browser) useOpts.push(`browserName: ${JSON.stringify(spec.browser)}`);
  const viewport = !isElectron ? spec.target.viewport ?? { width: 1280, height: 800 } : undefined;
  if (!isElectron && spec.locale) useOpts.push(`locale: ${JSON.stringify(spec.locale)}`);
  if (!isElectron && spec.timezone) useOpts.push(`timezoneId: ${JSON.stringify(spec.timezone)}`);
  if (viewport) useOpts.push(`viewport: ${JSON.stringify(viewport)}`);
  // browserName forces a worker, so Playwright only accepts it at file level.
  if (useOpts.length > 0) {
    lines.push(`test.use({ ${useOpts.join(', ')} });`);
    lines.push('');
  }
  const steps = [...(spec.before ?? []), ...spec.steps, ...(spec.after ?? [])];
  if (steps.some((step) => step.kind === 'request' && step.expectJson !== undefined)) {
    lines.push(jsonAssertion, '');
  }
  lines.push(`test.describe(${JSON.stringify(spec.name)}, () => {`);
  for (const c of cases) {
    const saved = new Set<string>();
    const title = c.caseLabel ?? c.name;
    const throttle = usesThrottling(c);
    if (throttle && (isElectron || (c.browser && c.browser !== 'chromium'))) {
      throw new Error('Network latency and speed limits are only supported on Chromium web tests.');
    }
    if (!isElectron) {
      const fixtures = throttle ? 'page, browserName' : 'page';
      lines.push(`  test(${JSON.stringify(title)}, async ({ ${fixtures} }) => {`);
      if (throttle) {
        lines.push('    if (browserName !== "chromium") throw new Error("Network limits require Chromium.");');
        lines.push('    let networkSession: import("@playwright/test").CDPSession | undefined;');
      }
      lines.push('    const vars: Record<string, string> = {};');
      const target = resolveTargetUrl(c.target.url, c.dir);
      if (target) {
        lines.push(`    await page.goto(${JSON.stringify(target)});`);
      }
      const beforeLines = (c.before ?? []).flatMap((step) => emitStep(step, c, saved, '    '));
      const mainLines = c.steps.flatMap((step) => emitStep(step, c, saved, '    '));
      const afterLines = (c.after ?? []).flatMap((step) => emitStep(step, c, saved, '    '));
      if (afterLines.length > 0) {
        lines.push('    try {');
        lines.push(...beforeLines.map((l) => `  ${l}`));
        lines.push(...mainLines.map((l) => `  ${l}`));
        lines.push('    } finally {');
        lines.push(...afterLines.map((l) => `  ${l}`));
        lines.push('    }');
      } else {
        lines.push(...beforeLines);
        lines.push(...mainLines);
      }
      lines.push('  });');
      continue;
    }

    const timeout = spec.timeoutMs ?? 15_000;
    lines.push(`  test(${JSON.stringify(title)}, async () => {`);
    lines.push('    const vars: Record<string, string> = {};');
    lines.push(`    const electronApp = await electron.launch(${JSON.stringify(electronLaunchOptions(spec, c))});`);
    lines.push('    try {');
    lines.push(`      const page = await electronApp.firstWindow({ timeout: ${timeout} });`);
    const beforeLines = (c.before ?? []).flatMap((step) => emitStep(step, c, saved, '      '));
    const mainLines = c.steps.flatMap((step) => emitStep(step, c, saved, '      '));
    const afterLines = (c.after ?? []).flatMap((step) => emitStep(step, c, saved, '      '));
    if (afterLines.length > 0) {
      lines.push('      try {');
      lines.push(...beforeLines.map((l) => `  ${l}`));
      lines.push(...mainLines.map((l) => `  ${l}`));
      lines.push('      } finally {');
      lines.push(...afterLines.map((l) => `  ${l}`));
      lines.push('      }');
    } else {
      lines.push(...beforeLines);
      lines.push(...mainLines);
    }
    lines.push('    } finally {');
    lines.push('      await electronApp.close();');
    lines.push('    }');
    lines.push('  });');
  }
  lines.push('});');
  lines.push('');
  return lines.join('\n');
}

export interface ExportResult {
  source: string;
  output: string;
}

/** RUVI visual baselines that match the default Playwright snapshot paths for an exported file. */
function exportedSnapshots(spec: TestSpec, outFile: string, cwd: string): Array<{ from: string; to: string }> {
  const cases = expandSpecCases(spec);
  const steps = cases
    .flatMap((c) => [...(c.before ?? []), ...c.steps, ...(c.after ?? [])])
    .filter((step): step is Extract<Step, { kind: 'visual' }> => step.kind === 'visual');
  const dir = path.join(path.dirname(outFile), `${path.basename(outFile)}-snapshots`);
  const seen = new Set<string>();
  const out: Array<{ from: string; to: string }> = [];
  for (const step of steps) {
    const from = baselineFile(spec.file, step.name, cwd);
    const to = path.join(dir, `${screenshotSlug(step.name)}-${process.platform}.png`);
    if (seen.has(to) || !fs.existsSync(from)) continue;
    seen.add(to);
    out.push({ from, to });
  }
  return out;
}

/** Export one or more test files or folders into standalone Playwright tests. */
export function exportToPlaywright(
  inputs: string[],
  outDir: string,
  cwd = process.cwd(),
): ExportResult[] {
  const files: string[] = [];
  for (const input of inputs) {
    const resolved = path.resolve(cwd, input);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      files.push(...findTestFiles(resolved));
    } else {
      files.push(resolved);
    }
  }
  if (files.length === 0) throw new Error('No test files found to export.');
  const planned: Array<{
    source: string;
    outFile: string;
    code: string;
    write: boolean;
    snapshots: Array<{ from: string; to: string }>;
  }> = [];
  const errors: string[] = [];
  const used = new Set<string>();
  for (const file of files) {
    try {
      const spec = loadSpec(file, undefined, cwd);
      const code = exportSpecToPlaywright(spec);
      const base = `${path.basename(file).replace(/\.(ya?ml|txt)$/i, '')}.spec.ts`;
      let name = base;
      let n = 2;
      while (used.has(name.toLowerCase())) name = base.replace(/\.spec\.ts$/, `-${n++}.spec.ts`);
      used.add(name.toLowerCase());
      const outFile = path.resolve(cwd, outDir, name);
      if (fs.existsSync(outFile)) {
        let existing = '';
        try {
          existing = fs.readFileSync(outFile, 'utf8');
        } catch {
          throw new Error(`Refusing to overwrite existing path ${path.relative(cwd, outFile)}. Choose another --out folder.`);
        }
        // Only identical generated output can be reused. Never overwrite manual edits.
        if (existing !== code) {
          throw new Error(
            `Refusing to overwrite existing file ${path.relative(cwd, outFile)}. Move or delete it, or choose another --out folder.`,
          );
        }
        planned.push({
          source: path.relative(cwd, file) || file,
          outFile,
          code,
          write: false,
          snapshots: exportedSnapshots(spec, outFile, cwd),
        });
      } else {
        planned.push({
          source: path.relative(cwd, file) || file,
          outFile,
          code,
          write: true,
          snapshots: exportedSnapshots(spec, outFile, cwd),
        });
      }
    } catch (err) {
      errors.push(`${path.relative(cwd, file) || file}: ${(err as Error).message}`);
    }
  }
  if (errors.length > 0) {
    throw new Error(`Could not export ${errors.length} test(s):\n${errors.join('\n')}`);
  }
  const results: ExportResult[] = [];
  for (const item of planned) {
    if (item.write) {
      fs.mkdirSync(path.dirname(item.outFile), { recursive: true });
      fs.writeFileSync(item.outFile, item.code);
    }
    for (const snapshot of item.snapshots) {
      // Copy the existing RUVI baseline so the exported visual test can run as-is.
      if (fs.existsSync(snapshot.to)) continue;
      fs.mkdirSync(path.dirname(snapshot.to), { recursive: true });
      fs.copyFileSync(snapshot.from, snapshot.to);
    }
    results.push({ source: item.source, output: path.relative(cwd, item.outFile) || item.outFile });
  }
  return results;
}
