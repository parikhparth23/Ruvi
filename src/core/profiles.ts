import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { configFile } from './health.js';
import type { BrowserName, TestSpec, ViewportConfig } from './types.js';
import { BROWSERS } from './spec.js';
import { substituteDeep } from './vars.js';

export interface EnvironmentProfile {
  name: string;
  target?: {
    url?: string;
    viewport?: ViewportConfig;
    headless?: boolean;
  };
  /** Extra template variables (available as {{name}}). */
  vars?: Record<string, string>;
  /** Values for {{env.NAME}} templates during this run. */
  env?: Record<string, string>;
  browser?: BrowserName;
  timeoutMs?: number;
}

function parseProfile(name: string, raw: unknown, cwd: string): EnvironmentProfile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Profile "${name}" in ${path.relative(cwd, configFile(cwd))} must be an object.`);
  }
  const o = raw as Record<string, unknown>;
  const profile: EnvironmentProfile = { name };
  if (o.target !== undefined) {
    if (!o.target || typeof o.target !== 'object' || Array.isArray(o.target)) {
      throw new Error(`Profile "${name}": "target" must be an object.`);
    }
    const t = o.target as Record<string, unknown>;
    const allowed = ['url', 'viewport', 'headless'];
    for (const key of Object.keys(t)) {
      if (!allowed.includes(key)) throw new Error(`Profile "${name}": unknown target field "${key}".`);
    }
    profile.target = {};
    if (t.url !== undefined) {
      if (typeof t.url !== 'string' || !t.url.trim()) throw new Error(`Profile "${name}": target.url must be a non-empty string.`);
      profile.target.url = t.url;
    }
    if (t.viewport !== undefined) {
      if (!t.viewport || typeof t.viewport !== 'object' || Array.isArray(t.viewport)) {
        throw new Error(`Profile "${name}": target.viewport needs width and height numbers.`);
      }
      const v = t.viewport as Record<string, unknown>;
      if (typeof v.width !== 'number' || typeof v.height !== 'number' || v.width <= 0 || v.height <= 0) {
        throw new Error(`Profile "${name}": target.viewport needs positive width and height numbers.`);
      }
      profile.target.viewport = { width: v.width, height: v.height };
    }
    if (t.headless !== undefined) {
      if (typeof t.headless !== 'boolean') throw new Error(`Profile "${name}": target.headless must be true or false.`);
      profile.target.headless = t.headless;
    }
  }
  const stringMap = (value: unknown, field: string): Record<string, string> | undefined => {
    if (value === undefined) return undefined;
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`Profile "${name}": "${field}" must be a map of values.`);
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined || v === null || typeof v === 'object') {
        throw new Error(`Profile "${name}": ${field}.${k} must be a text, number, or boolean value.`);
      }
      out[k] = String(v);
    }
    return out;
  };
  profile.vars = stringMap(o.vars, 'vars');
  profile.env = stringMap(o.env, 'env');
  if (o.browser !== undefined) {
    if (typeof o.browser !== 'string' || !BROWSERS.includes(o.browser as BrowserName)) {
      throw new Error(`Profile "${name}": "browser" must be one of: ${BROWSERS.join(', ')}.`);
    }
    profile.browser = o.browser as BrowserName;
  }
  if (o.timeoutMs !== undefined) {
    if (typeof o.timeoutMs !== 'number' || !Number.isFinite(o.timeoutMs) || o.timeoutMs <= 0) {
      throw new Error(`Profile "${name}": "timeoutMs" must be a positive number.`);
    }
    profile.timeoutMs = o.timeoutMs;
  }
  return profile;
}

/** Read environment profiles from .ruvi/config.yaml. */
export function loadProfiles(cwd = process.cwd()): Record<string, EnvironmentProfile> {
  const file = configFile(cwd);
  if (!fs.existsSync(file)) return {};
  let doc: Record<string, unknown> | null;
  try {
    doc = parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown> | null;
  } catch (err) {
    throw new Error(`Cannot parse ${path.relative(cwd, file)}: ${(err as Error).message}`);
  }
  if (!doc || typeof doc !== 'object' || doc.profiles === undefined) return {};
  if (!doc.profiles || typeof doc.profiles !== 'object' || Array.isArray(doc.profiles)) {
    throw new Error(`${path.relative(cwd, file)}: "profiles" must be a map of profile names.`);
  }
  const out: Record<string, EnvironmentProfile> = {};
  for (const [name, raw] of Object.entries(doc.profiles as Record<string, unknown>)) {
    out[name] = parseProfile(name, raw, cwd);
  }
  return out;
}

/** Find a profile by option or RUVI_PROFILE. */
export function resolveProfile(
  cwd = process.cwd(),
  requested?: string,
): { name: string; profile: EnvironmentProfile } | undefined {
  const name = requested ?? (process.env.RUVI_PROFILE?.trim() || undefined);
  if (!name) return undefined;
  const profiles = loadProfiles(cwd);
  const profile = profiles[name];
  if (!profile) {
    const available = Object.keys(profiles);
    throw new Error(
      `Profile "${name}" was not found in .ruvi/config.yaml.${available.length > 0 ? ` Available profiles: ${available.join(', ')}.` : ' Add a "profiles:" section to .ruvi/config.yaml.'}`,
    );
  }
  return { name, profile };
}

/**
 * Temporarily set the profile's env values in process.env so {{env.NAME}}
 * templates resolve while loading and running tests. Call restore() when done.
 */
export function activateProfile(
  cwd = process.cwd(),
  requested?: string,
): { name?: string; profile?: EnvironmentProfile; restore: () => void } {
  const found = resolveProfile(cwd, requested);
  if (!found) return { restore: () => {} };
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(found.profile.env ?? {})) {
    previous.set(key, process.env[key]);
    process.env[key] = value;
  }
  let restored = false;
  return {
    name: found.name,
    profile: found.profile,
    restore: () => {
      if (restored) return;
      restored = true;
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    },
  };
}

/** Merge profile target, vars, env templates, browser and timeout into a spec. */
export function applyProfile(spec: TestSpec, profile: EnvironmentProfile | undefined): TestSpec {
  if (!profile) return spec;
  const envVars: Record<string, string> = {};
  for (const [key, value] of Object.entries(profile.env ?? {})) envVars[`env.${key}`] = value;
  const vars: Record<string, string> = { ...(spec.vars ?? {}), ...(profile.vars ?? {}), ...envVars };
  const next: TestSpec = { ...spec, vars };
  if (profile.target) {
    const mergedTarget = { ...spec.target, ...profile.target };
    if (profile.target.url !== undefined) mergedTarget.url = profile.target.url;
    if (profile.target.viewport !== undefined) mergedTarget.viewport = profile.target.viewport;
    if (profile.target.headless !== undefined) mergedTarget.headless = profile.target.headless;
    next.target = substituteDeep(mergedTarget, vars) as TestSpec['target'];
  } else if (Object.keys(vars).length > 0) {
    next.target = substituteDeep(spec.target, vars) as TestSpec['target'];
  }
  if (profile.browser) next.browser = profile.browser;
  if (profile.timeoutMs !== undefined) next.timeoutMs = profile.timeoutMs;
  if (spec.cases) {
    // Case variables overlay profile vars later in expandSpecCases().
    next.steps = substituteDeep(spec.steps, vars) as TestSpec['steps'];
    if (spec.before) next.before = substituteDeep(spec.before, vars) as TestSpec['steps'];
    if (spec.after) next.after = substituteDeep(spec.after, vars) as TestSpec['steps'];
  } else {
    next.steps = substituteDeep(spec.steps, vars) as TestSpec['steps'];
    if (spec.before) next.before = substituteDeep(spec.before, vars) as TestSpec['steps'];
    if (spec.after) next.after = substituteDeep(spec.after, vars) as TestSpec['steps'];
  }
  return next;
}
