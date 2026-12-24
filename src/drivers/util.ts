import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Find the adb executable: MIDSCENE_ADB_PATH, ANDROID_HOME / ANDROID_SDK_ROOT,
 * common Android SDK folders, then the PATH. Returns a path or the command name.
 */
export function findAdbPath(): string | undefined {
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const env = process.env;
  const home = os.homedir();
  const candidates: string[] = [];
  if (env.MIDSCENE_ADB_PATH) candidates.push(env.MIDSCENE_ADB_PATH);
  for (const sdk of [env.ANDROID_HOME, env.ANDROID_SDK_ROOT]) {
    if (sdk) candidates.push(path.join(sdk, 'platform-tools', exe));
  }
  candidates.push(
    path.join(home, 'Android', 'Sdk', 'platform-tools', exe),
    path.join(home, 'Library', 'Android', 'sdk', 'platform-tools', exe),
  );
  if (env.LOCALAPPDATA) candidates.push(path.join(env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', exe));
  candidates.push(
    '/usr/lib/android-sdk/platform-tools/adb',
    '/opt/android-sdk/platform-tools/adb',
    '/usr/local/android-sdk/platform-tools/adb',
  );
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch {
      // keep looking
    }
  }
  try {
    const res = spawnSync(exe, ['version'], { stdio: 'ignore', timeout: 8000 });
    if (res.status === 0) return exe;
  } catch {
    // not on PATH
  }
  return undefined;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Turn a relative path into a file:// URL. Keep http(s) and other schemes as-is. */
export function resolveTargetUrl(url: string | undefined, specDir: string): string | undefined {
  if (!url) return url;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !path.isAbsolute(url)) return url;
  // Keep the query and fragment out of the filesystem path.
  const suffix = url.search(/[?#]/);
  const file = suffix < 0 ? url : url.slice(0, suffix);
  const base = pathToFileURL(path.resolve(specDir, file));
  return suffix < 0 ? base.href : new URL(url.slice(suffix), base).href;
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/** Import an optional Midscene package and return a clear error if it is missing. */
export async function loadMidscene<T = Record<string, any>>(specifier: string, installName: string): Promise<T> {
  try {
    return (await import(specifier)) as T;
  } catch (err) {
    const msg = errorMessage(err);
    if (/Cannot find (module|package)|ERR_MODULE_NOT_FOUND/i.test(msg)) {
      const first = msg.split('\n')[0].slice(0, 200);
      throw new Error(
        `The AI engine "${installName}" is not installed (or a package it needs is missing). Run: npm install ${installName} — ${first}`,
      );
    }
    throw err;
  }
}

type AnyAgent = Record<string, any>;

/** Call the first method that exists on a Midscene agent (old and new API names). */
export async function callAgent(agent: AnyAgent, names: string[], ...args: unknown[]): Promise<any> {
  for (const name of names) {
    const fn = agent[name];
    if (typeof fn === 'function') return await fn.apply(agent, args);
  }
  throw new Error(`The agent does not support any of: ${names.join(', ')}.`);
}

export function hasAgentMethod(agent: AnyAgent, names: string[]): boolean {
  return names.some((name) => typeof agent[name] === 'function');
}

async function grab(fn: unknown, thisArg: unknown): Promise<Buffer | undefined> {
  if (typeof fn !== 'function') return undefined;
  const out = await (fn as (...a: unknown[]) => Promise<unknown>).call(thisArg);
  if (Buffer.isBuffer(out)) return out;
  if (typeof out === 'string') {
    const clean = out.replace(/^data:image\/[a-zA-Z+]+;base64,/, '');
    return Buffer.from(clean, 'base64');
  }
  return undefined;
}

/** Best-effort screenshot for a Midscene device. Returns undefined when unsupported. */
export async function agentScreenshot(agent: AnyAgent): Promise<Buffer | undefined> {
  for (const holder of [agent?.device, agent?.interface, agent]) {
    if (!holder) continue;
    for (const name of ['screenshotBase64', 'screenshot']) {
      try {
        const buf = await grab(holder[name], holder);
        if (buf && buf.length > 0) return buf;
      } catch {
        // try the next option
      }
    }
  }
  return undefined;
}

export function resolveExistingPath(value: string | undefined, specDir: string, what: string): string {
  if (!value) throw new Error(`${what} is required for this platform.`);
  const full = path.resolve(specDir, value);
  if (!fs.existsSync(full)) {
    throw new Error(`${what} does not exist: ${full}`);
  }
  return full;
}
