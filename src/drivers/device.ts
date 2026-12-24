import { spawn, type ChildProcess } from 'node:child_process';
import { ensureMidsceneEnv } from '../core/ai.js';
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

  constructor(platform: 'android' | 'ios' | 'desktop') {
    this.platform = platform;
  }

  hasAi(): boolean {
    return true;
  }

  async init(target: TargetConfig, specDir: string, ctx: DriverContext): Promise<void> {
    this.specDir = specDir;
    this.ctx = ctx;
    await ensureMidsceneEnv();

    if (this.platform === 'android') {
      const mod = await loadMidscene<AnyAgent>('@midscene/android', '@midscene/android');
      if (typeof mod.agentFromAdbDevice !== 'function') {
        throw new Error('@midscene/android does not export agentFromAdbDevice.');
      }
      ctx.onLog(target.deviceId ? `connecting to Android device ${target.deviceId}` : 'connecting to the first Android device');
      // adb may be outside PATH (Android Studio's SDK folder): pass the full path to Midscene.
      const adbPath = findAdbPath();
      this.agent = await mod.agentFromAdbDevice(target.deviceId, adbPath ? { androidAdbPath: adbPath } : undefined);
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
      const mod = await loadMidscene<AnyAgent>('@midscene/ios', '@midscene/ios');
      if (typeof mod.agentFromWebDriverAgent !== 'function') {
        throw new Error('@midscene/ios does not export agentFromWebDriverAgent.');
      }
      const options: Record<string, unknown> = {};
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
    const mod = await loadMidscene<AnyAgent>('@midscene/computer', '@midscene/computer');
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

  supportsAi(): boolean {
    return this.agent ? hasAgentMethod(this.agent, AI_NAMES.act) : false;
  }
}
