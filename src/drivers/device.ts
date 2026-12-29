import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { selectA11yRules, type A11yIssue, type A11yOptions } from '../core/a11y.js';
import { auditNativeTree, nativeTreeText, parseAndroidUiXml, parseIosSource, type NativeNode } from '../core/a11y-native.js';
import { checkI18nText, type I18nIssue, type I18nRequest } from '../core/i18n.js';
import type { Platform, TargetConfig } from '../core/types.js';
import type { Driver, DriverContext } from './base.js';
import {
  agentScreenshot,
  callAgent,
  findAdbPath,
  hasAgentMethod,
  loadMidscene,
  resolveExistingPath,
  resolveTargetUrl,
  sleep,
} from './util.js';

type AnyAgent = Record<string, any>;
const execFileAsync = promisify(execFile);

/**
 * Start a desktop app. On macOS a ".app" is a folder bundle, so "open" starts it;
 * spawn() would fail with EACCES.
 */
async function startDesktopApp(app: string, args: string[]): Promise<ChildProcess | undefined> {
  if (process.platform === 'darwin' && /\.app\/?$/i.test(app)) {
    await new Promise<void>((resolve, reject) => {
      const child = spawn('open', ['-na', app, ...(args.length ? ['--args', ...args] : [])], { stdio: 'ignore' });
      child.once('error', reject);
      child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`Could not open ${app} (open exited with code ${code}).`))));
    });
    return undefined;
  }
  return await new Promise<ChildProcess>((resolve, reject) => {
    const child = spawn(app, args, { stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => resolve(child));
  });
}

const AI_NAMES = {
  act: ['act', 'aiAct'],
  tap: ['tap', 'aiTap'],
  input: ['input', 'aiInput'],
  assert: ['assert', 'aiAssert'],
  query: ['query', 'aiQuery'],
};

/**
 * AI-only driver for devices:
 * - android: @midscene/android over adb (agentFromAdbDevice)
 * - ios:     @midscene/ios over WebDriverAgent (agentFromWebDriverAgent)
 * - desktop: @midscene/computer on the local desktop (agentForComputer)
 */
export class DeviceDriver implements Driver {
  readonly platform: Platform;
  private agent?: AnyAgent;
  private specDir = '';
  private ctx!: DriverContext;
  private child?: ChildProcess;
  private adbPath?: string;
  private deviceId?: string;
  private wdaHost?: string;
  private wdaPort?: number;

  constructor(platform: 'android' | 'ios' | 'desktop') {
    this.platform = platform;
  }

  hasAi(): boolean {
    return true;
  }

  async init(target: TargetConfig, specDir: string, ctx: DriverContext): Promise<void> {
    this.specDir = specDir;
    this.ctx = ctx;

    if (this.platform === 'android') {
      const mod = await loadMidscene<AnyAgent>('@midscene/android');
      if (typeof mod.agentFromAdbDevice !== 'function') {
        throw new Error('@midscene/android does not export agentFromAdbDevice.');
      }
      ctx.onLog(target.deviceId ? `connecting to Android device ${target.deviceId}` : 'connecting to the first Android device');
      // adb may be outside PATH (Android Studio's SDK folder): pass the full path to Midscene.
      this.adbPath = findAdbPath();
      this.deviceId = target.deviceId;
      this.agent = await mod.agentFromAdbDevice(target.deviceId, this.adbPath ? { androidAdbPath: this.adbPath } : undefined);
      const launchTarget = resolveTargetUrl(target.url, specDir) ?? target.appId;
      if (launchTarget) {
        ctx.onLog(`opening ${launchTarget}`);
        await callAgent(this.agent!, ['launch'], launchTarget);
        // The app needs a moment to draw its first screen before the first AI step takes a screenshot.
        await sleep(2500);
      }
      return;
    }

    if (this.platform === 'ios') {
      const mod = await loadMidscene<AnyAgent>('@midscene/ios');
      if (typeof mod.agentFromWebDriverAgent !== 'function') {
        throw new Error('@midscene/ios does not export agentFromWebDriverAgent.');
      }
      const options: Record<string, unknown> = {};
      this.wdaHost = target.wdaHost;
      this.wdaPort = target.wdaPort;
      if (target.wdaHost) options.wdaHost = target.wdaHost;
      if (target.wdaPort) options.wdaPort = target.wdaPort;
      ctx.onLog(`connecting to WebDriverAgent at ${target.wdaHost ?? 'localhost'}:${target.wdaPort ?? 8100}`);
      this.agent = await mod.agentFromWebDriverAgent(options);
      const launchTarget = resolveTargetUrl(target.url, specDir) ?? target.bundleId ?? target.appId;
      if (launchTarget) {
        ctx.onLog(`opening ${launchTarget}`);
        await callAgent(this.agent!, ['launch'], launchTarget);
        await sleep(2500);
      }
      return;
    }

    // Local desktop (Windows, macOS, Linux)
    const mod = await loadMidscene<AnyAgent>('@midscene/computer');
    if (typeof mod.agentForComputer !== 'function') {
      throw new Error('@midscene/computer does not export agentForComputer.');
    }
    const options: Record<string, unknown> = {};
    if (target.displayId) options.displayId = target.displayId;
    if (target.headless) options.headless = true;
    ctx.onLog('connecting to the local desktop');
    this.agent = await mod.agentForComputer(options);

    if (target.appPath) {
      const app = resolveExistingPath(target.appPath, specDir, 'Desktop "appPath"');
      ctx.onLog(`starting ${app}`);
      this.child = await startDesktopApp(app, target.args ?? []);
      await sleep(2500);
    }
  }

  async close(): Promise<void> {
    try {
      await this.agent?.destroy?.();
    } catch {
      // ignore cleanup errors
    }
    if (this.child && !this.child.killed) {
      try {
        this.child.kill();
      } catch {
        // ignore cleanup errors
      }
    }
  }

  async screenshot(): Promise<Buffer | undefined> {
    if (!this.agent) return undefined;
    return agentScreenshot(this.agent);
  }

  private needAgent(): AnyAgent {
    if (!this.agent) throw new Error('The device is not connected.');
    return this.agent;
  }

  async launch(target: string): Promise<void> {
    await callAgent(this.needAgent(), ['launch'], target);
  }

  async aiAct(prompt: string): Promise<void> {
    await callAgent(this.needAgent(), AI_NAMES.act, prompt);
  }

  async aiTap(prompt: string): Promise<void> {
    await callAgent(this.needAgent(), AI_NAMES.tap, prompt);
  }

  async aiInput(prompt: string, value: string): Promise<void> {
    // Midscene signature: input(locatePrompt, { value }).
    await callAgent(this.needAgent(), AI_NAMES.input, prompt, { value });
  }

  async aiAssert(prompt: string): Promise<void> {
    await callAgent(this.needAgent(), AI_NAMES.assert, prompt);
  }

  async aiQuery(prompt: string): Promise<unknown> {
    return await callAgent(this.needAgent(), AI_NAMES.query, prompt);
  }

  private async runAdb(...args: string[]): Promise<string> {
    const adb = this.adbPath ?? findAdbPath() ?? 'adb';
    if (this.deviceId) args.unshift('-s', this.deviceId);
    try {
      const { stdout } = await execFileAsync(adb, args, { maxBuffer: 16 * 1024 * 1024, timeout: this.ctx?.timeoutMs ?? 60_000 });
      return String(stdout);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`adb command failed (${adb} ${args.join(' ')}): ${reason}`);
    }
  }

  private async readNativeTree(): Promise<NativeNode[]> {
    if (this.platform === 'android') {
      // uiautomator can exit successfully without writing a dump. Never reuse an old screen.
      const remote = `/sdcard/ruvi-${randomUUID()}.xml`;
      try {
        const status = await this.runAdb('shell', 'uiautomator', 'dump', remote);
        if (/^\s*error:/im.test(status)) throw new Error('Android uiautomator could not dump the current screen.');
        const xml = await this.runAdb('exec-out', 'cat', remote);
        if (!/<hierarchy\b/.test(xml) || !/<\/hierarchy>\s*$/.test(xml)) {
          throw new Error('Android uiautomator did not return a complete screen tree.');
        }
        const nodes = parseAndroidUiXml(xml);
        if (nodes.length === 0) {
          throw new Error('The Android screen tree is empty. Make sure a screen is open on the device, then run again.');
        }
        return nodes;
      } finally {
        await this.runAdb('shell', 'rm', '-f', remote).catch(() => {});
      }
    }
    if (this.platform === 'ios') {
      const host = this.wdaHost ?? '127.0.0.1';
      const port = this.wdaPort ?? 8100;
      let res: Response;
      try {
        res = await fetch(`http://${host}:${port}/source?format=json`, {
          signal: AbortSignal.timeout(this.ctx?.timeoutMs ?? 30_000),
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        throw new Error(`Cannot reach WebDriverAgent at ${host}:${port} for the iOS screen tree: ${reason}. Check that WDA runs on port ${port}.`);
      }
      if (!res.ok) {
        throw new Error(`WebDriverAgent /source returned HTTP ${res.status} for the iOS screen tree.`);
      }
      const nodes = parseIosSource(await res.json());
      if (nodes.length === 0) {
        throw new Error('The iOS screen tree is empty. Make sure a screen is open in the simulator, then run again.');
      }
      return nodes;
    }
    throw new Error('The screen tree is not available on native desktop.');
  }

  async a11yAudit(options?: A11yOptions): Promise<A11yIssue[]> {
    if (this.platform === 'android' || this.platform === 'ios') {
      const rules = selectA11yRules(options, 'native');
      if (rules?.length === 0) return [];
      let densityDpi: number | undefined;
      if (this.platform === 'android' && (!rules || rules.includes('touch-target'))) {
        const output = await this.runAdb('shell', 'wm', 'density');
        const density = output.match(/Override density:\s*(\d+)/i) ?? output.match(/Physical density:\s*(\d+)/i);
        densityDpi = Number(density?.[1]);
        if (!Number.isSafeInteger(densityDpi) || densityDpi <= 0) {
          throw new Error('Cannot check Android touch targets without a valid display density from adb shell wm density.');
        }
      }
      return auditNativeTree(this.platform, await this.readNativeTree(), rules, densityDpi);
    }
    throw new Error(
      'The "a11y" step is not supported on native desktop yet: the desktop driver only sees screenshots, not an accessibility tree. Use a11y on web, Electron, Android, or iOS. On desktop, use an AI assert step for specific checks.',
    );
  }

  /**
   * Internationalization checks on the visible text of the native screen.
   * Language tag and text direction need a document, so they do not run here.
   */
  async i18nAudit(request: I18nRequest): Promise<I18nIssue[]> {
    if (this.platform === 'desktop') {
      throw new Error(
        'The "i18n" step is not supported on native desktop yet: the desktop driver only sees screenshots, not the screen text. Use i18n on web, Electron, Android, or iOS.',
      );
    }
    const text = nativeTreeText(await this.readNativeTree());
    if (!text) throw new Error('The native screen tree has no visible text or labels to check for i18n.');
    return checkI18nText({ ...request, text });
  }

  supportsAi(): boolean {
    return this.agent ? hasAgentMethod(this.agent, AI_NAMES.act) : false;
  }
}
