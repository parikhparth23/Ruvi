import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { normalizeA11yOptions } from './a11y.js';
import {
  describeNetwork,
  isNetworkPreset,
  NETWORK_PRESET_NAMES,
  networkOverrides,
  resolveNetworkConditions,
  type NetworkConditionsInput,
  type NetworkPreset,
} from './network.js';
import { loadDataVars } from './data.js';
import type { BrowserName, Engine, PerformanceThresholds, Platform, Step, TargetConfig, TestSpec, VisualClip } from './types.js';
import { substituteDeep, substituteString } from './vars.js';

export const PLATFORMS: Platform[] = ['web', 'android', 'ios', 'desktop', 'electron'];
export const ENGINES: Engine[] = ['playwright', 'midscene', 'maestro'];
export const BROWSERS: BrowserName[] = ['chromium', 'firefox', 'webkit'];

/** Canonical locale tag for browser settings and i18n checks, for example "de-DE". */
export function normalizeLocale(raw: unknown, where: string): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error(`${where} needs a locale such as "de-DE".`);
  }
  try {
    const list = Intl.getCanonicalLocales(raw.trim());
    if (!list[0]) throw new Error('empty locale');
    return list[0];
  } catch {
    throw new Error(`${where} is not a valid locale: "${String(raw)}". Use a tag like "de-DE" or "fr-CA".`);
  }
}

/** Canonical IANA time zone name, for example "Europe/Berlin". */
export function normalizeTimezone(raw: unknown, where: string): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error(`${where} needs a time zone such as "Europe/Berlin".`);
  }
  try {
    // Intl also accepts fixed offsets on newer Node versions. Browsers expect IANA names.
    if (/^[+-]/.test(raw.trim())) throw new Error('fixed offset');
    return new Intl.DateTimeFormat('en-US', { timeZone: raw.trim() }).resolvedOptions().timeZone;
  } catch {
    throw new Error(`${where} is not a valid time zone: "${String(raw)}". Use an IANA name like "Europe/Berlin" or "America/New_York".`);
  }
}

export const STEP_NAMES = [
  'goto',
  'launch',
  'click',
  'fill',
  'select',
  'upload',
  'download',
  'drag',
  'press',
  'expectText',
  'expectNotText',
  'expectVisible',
  'expectHidden',
  'wait',
  'request',
  'mock',
  'unmock',
  'network',
  'i18n',
  'a11y',
  'performance',
  'visual',
  'use',
  'email',
  'sms',
  'act',
  'tap',
  'input',
  'assert',
  'query',
];

function needString(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${where} needs a non-empty string.`);
  }
  return value;
}

function needObject(value: unknown, where: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${where} needs an object.`);
  }
  return value as Record<string, unknown>;
}

function optionalString(value: unknown, where: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return needString(value, where);
}

function optionalRegex(value: unknown, where: string): string | undefined {
  const text = optionalString(value, where);
  if (text === undefined) return undefined;
  try {
    new RegExp(text);
  } catch (err) {
    throw new Error(`${where} is not a valid regular expression: ${(err as Error).message}`);
  }
  return text;
}

function optionalTimeout(value: unknown, where: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${where} needs a positive number of milliseconds.`);
  }
  return value;
}

function parseVars(value: unknown, where: string): { values: Record<string, string>; secretKeys: string[] } {
  const obj = needObject(value, where);
  const values: Record<string, string> = {};
  const secretKeys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      // { value: "...", secret: true } marks a secret variable.
      const o = v as Record<string, unknown>;
      if (typeof o.value !== 'string' && typeof o.value !== 'number') {
        throw new Error(`${where}.${k} needs a "value" text or number.`);
      }
      values[k] = String(o.value);
      if (o.secret === true) secretKeys.push(k);
    } else {
      if (v === undefined || v === null || typeof v === 'object') {
        throw new Error(`${where}.${k} needs a text or number value.`);
      }
      values[k] = String(v);
    }
  }
  return { values, secretKeys };
}

function secretFlag(v: Record<string, unknown>): boolean {
  return v.secret === true;
}

function parseStringMap(value: unknown, where: string): Record<string, string> {
  const obj = needObject(value, where);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null || typeof v === 'object') {
      throw new Error(`${where}.${k} needs a text, number or boolean value.`);
    }
    out[k] = String(v);
  }
  return out;
}

function optionalStatus(value: unknown, where: string): number | number[] | undefined {
  if (value === undefined || value === null) return undefined;
  const one = (v: unknown): number => {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 100 || v > 599) {
      throw new Error(`${where} needs an HTTP status code from 100 to 599.`);
    }
    return v;
  };
  if (Array.isArray(value)) {
    if (value.length === 0) throw new Error(`${where} needs at least one HTTP status code.`);
    return value.map(one);
  }
  return one(value);
}

function parseClip(value: unknown, where: string): VisualClip {
  const v = needObject(value, where);
  const nums: Record<string, number> = {};
  for (const key of ['x', 'y', 'width', 'height']) {
    const n = v[key];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) {
      throw new Error(`${where} needs numbers "x", "y", "width", and "height".`);
    }
    nums[key] = n;
  }
  if (nums.width === 0 || nums.height === 0) throw new Error(`${where}: "width" and "height" must be more than 0.`);
  return { x: nums.x, y: nums.y, width: nums.width, height: nums.height };
}

export function parseStep(raw: unknown, index: number): Step {
  const where = `Step ${index + 1}`;
  const obj = needObject(raw, where);
  const keys = Object.keys(obj);
  if (keys.length !== 1) {
    throw new Error(
      `${where} must have exactly one key (one of: ${STEP_NAMES.join(', ')}).`,
    );
  }
  const kind = keys[0];
  const value = obj[kind];

  switch (kind) {
    case 'goto':
      return { kind, url: needString(value, `${where} (goto)`) };
    case 'launch':
      return { kind, target: needString(value, `${where} (launch)`) };
    case 'click':
      return { kind, selector: needString(value, `${where} (click)`) };
    case 'fill': {
      const v = needObject(value, `${where} (fill)`);
      const text = v.value;
      if (typeof text !== 'string' && typeof text !== 'number') {
        throw new Error(`${where} (fill) needs "selector" and "value".`);
      }
      const step: Step = {
        kind,
        selector: needString(v.selector, `${where} (fill.selector)`),
        value: String(text),
      };
      if (secretFlag(v)) step.secret = true;
      return step;
    }
    case 'select': {
      if (typeof value === 'string') {
        throw new Error(`${where} (select) needs "selector" and "value": select: { selector: "#country", value: "DE" }`);
      }
      const v = needObject(value, `${where} (select)`);
      const text = v.value;
      if (typeof text !== 'string' && typeof text !== 'number') {
        throw new Error(`${where} (select) needs "selector" and "value".`);
      }
      const step: Step = {
        kind,
        selector: needString(v.selector, `${where} (select.selector)`),
        value: String(text),
      };
      if (secretFlag(v)) step.secret = true;
      return step;
    }
    case 'upload': {
      let selector: string;
      let files: string[];
      if (typeof value === 'string') {
        throw new Error(`${where} (upload) needs "selector" and "files": upload: { selector: "#photo", files: ["test.png"] }`);
      }
      const v = needObject(value, `${where} (upload)`);
      selector = needString(v.selector, `${where} (upload.selector)`);
      const rawFiles = v.files ?? v.file;
      const list = Array.isArray(rawFiles) ? rawFiles : [rawFiles];
      files = list.map((f, i) => needString(f, `${where} (upload.files[${i}])`));
      if (files.length === 0) throw new Error(`${where} (upload.files) needs at least one file path.`);
      return { kind, selector, files };
    }
    case 'download': {
      if (typeof value === 'string') return { kind, selector: needString(value, `${where} (download)`) };
      const v = needObject(value, `${where} (download)`);
      return { kind, selector: needString(v.selector ?? v.click, `${where} (download.selector)`) };
    }
    case 'drag': {
      const v = needObject(value, `${where} (drag)`);
      return {
        kind,
        from: needString(v.from, `${where} (drag.from)`),
        to: needString(v.to, `${where} (drag.to)`),
      };
    }
    case 'press':
      return { kind, key: needString(value, `${where} (press)`) };
    case 'expectText':
      return { kind, text: needString(value, `${where} (expectText)`) };
    case 'expectNotText':
      return { kind, text: needString(value, `${where} (expectNotText)`) };
    case 'expectVisible':
      return { kind, selector: needString(value, `${where} (expectVisible)`) };
    case 'expectHidden':
      return { kind, selector: needString(value, `${where} (expectHidden)`) };
    case 'wait': {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw new Error(`${where} (wait) needs a number of milliseconds.`);
      }
      return { kind, ms: value };
    }
    case 'request': {
      const v = needObject(value, `${where} (request)`);
      const allowed = ['method', 'url', 'headers', 'body', 'json', 'save', 'expectStatus', 'expectBody', 'expectJson', 'timeoutMs'];
      for (const key of Object.keys(v)) {
        if (!allowed.includes(key)) throw new Error(`${where} (request): unknown field "${key}". Use ${allowed.join(', ')}.`);
      }
      const method = (optionalString(v.method, `${where} (request.method)`) ?? 'GET').toUpperCase();
      if (!/^[A-Z]+$/.test(method)) throw new Error(`${where} (request.method) needs an HTTP method such as GET or POST.`);
      const step: Step = { kind, method, url: needString(v.url, `${where} (request.url)`) };
      if (v.headers !== undefined) step.headers = parseStringMap(v.headers, `${where} (request.headers)`);
      if (v.body !== undefined && v.json !== undefined) {
        throw new Error(`${where} (request) cannot have both "body" and "json".`);
      }
      if (v.body !== undefined) {
        if (typeof v.body === 'string') step.body = v.body;
        else if (typeof v.body === 'number' || typeof v.body === 'boolean') step.body = String(v.body);
        else throw new Error(`${where} (request.body) needs text. Use "json" for JSON data.`);
      }
      if (v.json !== undefined) step.json = v.json;
      if (v.save !== undefined) {
        const save = needString(v.save, `${where} (request.save)`);
        if (!/^[A-Za-z0-9_.-]+$/.test(save)) throw new Error(`${where} (request.save) needs a simple name (letters, numbers, ".", "_", "-").`);
        step.save = save;
      }
      const expectStatus = optionalStatus(v.expectStatus, `${where} (request.expectStatus)`);
      if (expectStatus !== undefined) step.expectStatus = expectStatus;
      if (v.expectBody !== undefined) step.expectBody = needString(v.expectBody, `${where} (request.expectBody)`);
      if (v.expectJson !== undefined) step.expectJson = v.expectJson;
      const timeoutMs = optionalTimeout(v.timeoutMs, `${where} (request.timeoutMs)`);
      if (timeoutMs !== undefined) step.timeoutMs = timeoutMs;
      return step;
    }
    case 'mock': {
      const v = needObject(value, `${where} (mock)`);
      const allowed = ['url', 'method', 'status', 'body', 'json', 'headers', 'delayMs', 'abort'];
      for (const key of Object.keys(v)) {
        if (!allowed.includes(key)) throw new Error(`${where} (mock): unknown field "${key}". Use ${allowed.join(', ')}.`);
      }
      const step: Step = { kind, url: needString(v.url, `${where} (mock.url)`) };
      if (v.method !== undefined) {
        const method = needString(v.method, `${where} (mock.method)`).toUpperCase();
        if (!/^[A-Z]+$/.test(method)) throw new Error(`${where} (mock.method) needs an HTTP method such as GET or POST.`);
        step.method = method;
      }
      if (v.status !== undefined) {
        const status = optionalStatus(v.status, `${where} (mock.status)`);
        if (Array.isArray(status)) throw new Error(`${where} (mock.status) needs one status code.`);
        if (status !== undefined) step.status = status;
      }
      if (v.body !== undefined && v.json !== undefined) {
        throw new Error(`${where} (mock) cannot have both "body" and "json".`);
      }
      if (v.body !== undefined) {
        if (typeof v.body === 'string') step.body = v.body;
        else if (typeof v.body === 'number' || typeof v.body === 'boolean') step.body = String(v.body);
        else throw new Error(`${where} (mock.body) needs text.`);
      }
      if (v.json !== undefined) step.json = v.json;
      if (v.headers !== undefined) step.headers = parseStringMap(v.headers, `${where} (mock.headers)`);
      if (v.delayMs !== undefined) {
        if (typeof v.delayMs !== 'number' || !Number.isFinite(v.delayMs) || v.delayMs < 0) {
          throw new Error(`${where} (mock.delayMs) needs a number of milliseconds (0 or more).`);
        }
        step.delayMs = v.delayMs;
      }
      if (v.abort !== undefined) {
        if (typeof v.abort !== 'boolean') throw new Error(`${where} (mock.abort) needs true or false.`);
        step.abort = v.abort;
      }
      return step;
    }
    case 'unmock': {
      if (value === undefined || value === null || value === true) return { kind };
      if (value === false) throw new Error(`${where} (unmock) needs a URL, true, or an empty value.`);
      if (typeof value === 'string') {
        if (value === '*' || value === 'all') return { kind };
        return { kind, url: needString(value, `${where} (unmock)`) };
      }
      if (typeof value === 'object' && !Array.isArray(value)) {
        const v = value as Record<string, unknown>;
        for (const key of Object.keys(v)) {
          if (key !== 'url') throw new Error(`${where} (unmock): unknown field "${key}". Use a URL string or "unmock: all".`);
        }
        if (v.url === undefined || v.url === null) return { kind };
        const url = needString(v.url, `${where} (unmock.url)`);
        return url === '*' || url === 'all' ? { kind } : { kind, url };
      }
      throw new Error(`${where} (unmock) needs a URL, true, or an empty value.`);
    }
    case 'i18n': {
      if (typeof value === 'string') {
        return { kind, locale: normalizeLocale(value, `${where} (i18n)`) };
      }
      if (value === undefined || value === null || value === true) return { kind };
      const v = needObject(value, `${where} (i18n)`);
      const allowed = ['locale', 'untranslated', 'date', 'dateStyle', 'number', 'currency', 'ignore', 'pseudo', 'direction'];
      for (const key of Object.keys(v)) {
        if (!allowed.includes(key)) throw new Error(`${where} (i18n): unknown field "${key}". Use ${allowed.join(', ')}.`);
      }
      const step: Step = { kind };
      if (v.locale !== undefined) step.locale = normalizeLocale(v.locale, `${where} (i18n.locale)`);
      if (v.untranslated !== undefined) {
        if (typeof v.untranslated !== 'boolean') throw new Error(`${where} (i18n.untranslated) needs true or false.`);
        step.untranslated = v.untranslated;
      }
      if (v.date !== undefined) {
        const text = needString(v.date, `${where} (i18n.date)`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || !Number.isFinite(Date.parse(text)) ||
            new Date(text).toISOString().slice(0, 10) !== text) {
          throw new Error(`${where} (i18n.date) needs an ISO date such as "2026-12-31".`);
        }
        step.date = text;
      }
      if (v.dateStyle !== undefined) {
        const styles = ['short', 'medium', 'long', 'full'];
        if (typeof v.dateStyle !== 'string' || !styles.includes(v.dateStyle)) {
          throw new Error(`${where} (i18n.dateStyle) must be one of: ${styles.join(', ')}.`);
        }
        step.dateStyle = v.dateStyle as NonNullable<typeof step.dateStyle>;
      }
      if (v.number !== undefined) {
        if (typeof v.number !== 'number' || !Number.isFinite(v.number)) {
          throw new Error(`${where} (i18n.number) needs a number, for example 1234.5.`);
        }
        step.number = v.number;
      }
      if (v.currency !== undefined) {
        const c = needObject(v.currency, `${where} (i18n.currency)`);
        for (const key of Object.keys(c)) {
          if (key !== 'amount' && key !== 'code') throw new Error(`${where} (i18n.currency): unknown field "${key}". Use amount and code.`);
        }
        if (typeof c.amount !== 'number' || !Number.isFinite(c.amount)) {
          throw new Error(`${where} (i18n.currency.amount) needs a number, for example 1234.5.`);
        }
        if (typeof c.code !== 'string' || !/^[A-Za-z]{3}$/.test(c.code.trim())) {
          throw new Error(`${where} (i18n.currency.code) needs a 3-letter currency code such as EUR or USD.`);
        }
        step.currency = { amount: c.amount, code: c.code.trim().toUpperCase() };
      }
      if (v.ignore !== undefined) {
        const list = Array.isArray(v.ignore) ? v.ignore : [v.ignore];
        step.ignore = list.map((item, i) => needString(item, `${where} (i18n.ignore[${i}])`).trim()).filter(Boolean);
      }
      if (v.pseudo !== undefined) {
        if (typeof v.pseudo !== 'boolean') throw new Error(`${where} (i18n.pseudo) needs true or false.`);
        step.pseudo = v.pseudo;
      }
      if (v.direction !== undefined) {
        if (v.direction !== 'ltr' && v.direction !== 'rtl') {
          throw new Error(`${where} (i18n.direction) must be "ltr" or "rtl".`);
        }
        step.direction = v.direction;
      }
      return step;
    }
    case 'network': {
      if (value === 'online' || value === 'reset' || value === true || value === null || value === undefined) return { kind };
      if (typeof value === 'string') {
        const name = value.trim().toLowerCase();
        if (name === 'online' || name === 'reset') return { kind };
        if (isNetworkPreset(name)) {
          return { kind, preset: name, ...resolveNetworkConditions(name) };
        }
        throw new Error(
          `${where} (network) needs a preset (${NETWORK_PRESET_NAMES.join(', ')}), "online"/"reset", or an object such as { preset: "4g", latencyMs: 100 }.`,
        );
      }
      const v = needObject(value, `${where} (network)`);
      const allowed = ['preset', 'offline', 'latencyMs', 'downloadKbps', 'uploadKbps'];
      for (const key of Object.keys(v)) {
        if (!allowed.includes(key)) throw new Error(`${where} (network): unknown field "${key}". Use ${allowed.join(', ')}.`);
      }
      let preset: NetworkPreset | undefined;
      if (v.preset !== undefined) {
        if (typeof v.preset !== 'string' || !isNetworkPreset(v.preset.trim().toLowerCase())) {
          throw new Error(`${where} (network.preset) must be one of: ${NETWORK_PRESET_NAMES.join(', ')}.`);
        }
        preset = v.preset.trim().toLowerCase() as NetworkPreset;
      }
      const overrides: NetworkConditionsInput = {};
      if (v.offline !== undefined) {
        if (typeof v.offline !== 'boolean') throw new Error(`${where} (network.offline) needs true or false.`);
        overrides.offline = v.offline;
      }
      if (v.latencyMs !== undefined) {
        if (typeof v.latencyMs !== 'number' || !Number.isFinite(v.latencyMs) || v.latencyMs < 0) {
          throw new Error(`${where} (network.latencyMs) needs a number of milliseconds (0 or more).`);
        }
        overrides.latencyMs = v.latencyMs;
      }
      for (const key of ['downloadKbps', 'uploadKbps'] as const) {
        const n = v[key];
        if (n === undefined) continue;
        if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) {
          throw new Error(`${where} (network.${key}) needs a positive number of kilobits per second.`);
        }
        overrides[key] = n;
      }
      return { kind, ...(preset ? { preset } : {}), ...resolveNetworkConditions(preset, overrides) };
    }
    case 'a11y':
      return { kind, ...normalizeA11yOptions(value, where) };
    case 'performance': {
      if (value === undefined || value === null || value === true) return { kind };
      const v = needObject(value, `${where} (performance)`);
      const keys: Array<keyof PerformanceThresholds> = [
        'maxLoadMs', 'maxDomContentLoadedMs', 'maxDurationMs', 'maxRequests', 'maxTransferBytes',
      ];
      const limits: PerformanceThresholds = {};
      for (const key of Object.keys(v)) {
        if (!(keys as string[]).includes(key)) {
          throw new Error(`${where} (performance): unknown field "${key}". Use ${keys.join(', ')}.`);
        }
        const n = v[key];
        if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) {
          throw new Error(`${where} (performance.${key}) needs a number (0 or more).`);
        }
        if (key === 'maxRequests' && !Number.isInteger(n)) {
          throw new Error(`${where} (performance.maxRequests) needs a whole number.`);
        }
        (limits as Record<string, number>)[key] = n;
      }
      return { kind, ...limits };
    }
    case 'visual': {
      if (typeof value === 'string') return { kind, name: needString(value, `${where} (visual)`) };
      const v = needObject(value, `${where} (visual)`);
      for (const key of Object.keys(v)) {
        if (!['name', 'threshold', 'mask', 'clip'].includes(key)) {
          throw new Error(`${where} (visual): unknown field "${key}". Use name, threshold, mask or clip.`);
        }
      }
      const threshold = v.threshold;
      if (threshold !== undefined && (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 100)) {
        throw new Error(`${where} (visual.threshold) needs a number from 0 to 100 (percent of pixels allowed to differ).`);
      }
      const step: Step = { kind, name: needString(v.name, `${where} (visual.name)`) };
      if (typeof threshold === 'number') step.threshold = threshold;
      if (v.mask !== undefined) {
        const list = Array.isArray(v.mask) ? v.mask : [v.mask];
        step.mask = list.map((m, i) => needString(m, `${where} (visual.mask[${i}])`));
      }
      if (v.clip !== undefined) step.clip = parseClip(v.clip, `${where} (visual.clip)`);
      return step;
    }
    case 'use': {
      if (typeof value === 'string') {
        return { kind, module: needModuleName(value, `${where} (use)`) };
      }
      const v = needObject(value, `${where} (use)`);
      const name = needModuleName(needString(v.module ?? v.name, `${where} (use.module)`), `${where} (use.module)`);
      const step: Step = { kind, module: name };
      if (v.vars !== undefined) {
        const parsed = parseVars(v.vars, `${where} (use.vars)`);
        step.vars = parsed.values;
        if (parsed.secretKeys.length > 0) step.secretVars = parsed.secretKeys;
      }
      return step;
    }
    case 'email': {
      const v = needObject(value, `${where} (email)`);
      const step: Step = { kind, name: optionalString(v.name, `${where} (email.name)`) ?? 'email' };
      const to = optionalString(v.to, `${where} (email.to)`);
      const from = optionalString(v.from, `${where} (email.from)`);
      const subject = optionalString(v.subject, `${where} (email.subject)`);
      const regex = optionalRegex(v.regex, `${where} (email.regex)`);
      const timeoutMs = optionalTimeout(v.timeoutMs, `${where} (email.timeoutMs)`);
      if (to !== undefined) step.to = to;
      if (from !== undefined) step.from = from;
      if (subject !== undefined) step.subject = subject;
      if (regex !== undefined) step.regex = regex;
      if (timeoutMs !== undefined) step.timeoutMs = timeoutMs;
      if (secretFlag(v)) step.secret = true;
      return step;
    }
    case 'sms': {
      const v = needObject(value, `${where} (sms)`);
      const step: Step = { kind, name: optionalString(v.name, `${where} (sms.name)`) ?? 'sms' };
      const from = optionalString(v.from, `${where} (sms.from)`);
      const regex = optionalRegex(v.regex, `${where} (sms.regex)`);
      const timeoutMs = optionalTimeout(v.timeoutMs, `${where} (sms.timeoutMs)`);
      if (from !== undefined) step.from = from;
      if (regex !== undefined) step.regex = regex;
      if (timeoutMs !== undefined) step.timeoutMs = timeoutMs;
      if (secretFlag(v)) step.secret = true;
      return step;
    }
    case 'act':
      return { kind, prompt: needString(value, `${where} (act)`) };
    case 'tap':
      return { kind, prompt: needString(value, `${where} (tap)`) };
    case 'assert':
      return { kind, prompt: needString(value, `${where} (assert)`) };
    case 'input': {
      const v = needObject(value, `${where} (input)`);
      const text = v.value;
      if (typeof text !== 'string' && typeof text !== 'number') {
        throw new Error(`${where} (input) needs "prompt" and "value".`);
      }
      const step: Step = {
        kind,
        prompt: needString(v.prompt, `${where} (input.prompt)`),
        value: String(text),
      };
      if (secretFlag(v)) step.secret = true;
      return step;
    }
    case 'query': {
      const v = needObject(value, `${where} (query)`);
      const step: Step = {
        kind,
        prompt: needString(v.prompt, `${where} (query.prompt)`),
        name: needString(v.name, `${where} (query.name)`),
      };
      if (secretFlag(v)) step.secret = true;
      return step;
    }
    default:
      throw new Error(
        `${where} uses unknown step "${kind}". Valid steps: ${STEP_NAMES.join(', ')}.`,
      );
  }
}

function needModuleName(value: string, where: string): string {
  const name = value.trim();
  if (!/^[A-Za-z0-9._-]+$/.test(name)) {
    throw new Error(`${where} has an invalid module name "${value}". Use letters, numbers, ".", "_", or "-" (no folders).`);
  }
  return name;
}

/** Turn a parsed Step back into the YAML shape, for writing test files. */
export function stepToYaml(step: Step): Record<string, unknown> {
  switch (step.kind) {
    case 'goto':
      return { goto: step.url };
    case 'launch':
      return { launch: step.target };
    case 'click':
      return { click: step.selector };
    case 'fill':
      return { fill: { selector: step.selector, value: step.value } };
    case 'select':
      return { select: { selector: step.selector, value: step.value } };
    case 'upload':
      return { upload: { selector: step.selector, files: step.files } };
    case 'download':
      return { download: step.selector };
    case 'drag':
      return { drag: { from: step.from, to: step.to } };
    case 'press':
      return { press: step.key };
    case 'expectText':
      return { expectText: step.text };
    case 'expectNotText':
      return { expectNotText: step.text };
    case 'expectVisible':
      return { expectVisible: step.selector };
    case 'expectHidden':
      return { expectHidden: step.selector };
    case 'wait':
      return { wait: step.ms };
    case 'request': {
      const opts: Record<string, unknown> = { method: step.method, url: step.url };
      if (step.headers) opts.headers = step.headers;
      if (step.body !== undefined) opts.body = step.body;
      if (step.json !== undefined) opts.json = step.json;
      if (step.save !== undefined) opts.save = step.save;
      if (step.expectStatus !== undefined) opts.expectStatus = step.expectStatus;
      if (step.expectBody !== undefined) opts.expectBody = step.expectBody;
      if (step.expectJson !== undefined) opts.expectJson = step.expectJson;
      if (step.timeoutMs !== undefined) opts.timeoutMs = step.timeoutMs;
      return { request: opts };
    }
    case 'mock': {
      const opts: Record<string, unknown> = { url: step.url };
      if (step.method !== undefined) opts.method = step.method;
      if (step.status !== undefined) opts.status = step.status;
      if (step.body !== undefined) opts.body = step.body;
      if (step.json !== undefined) opts.json = step.json;
      if (step.headers) opts.headers = step.headers;
      if (step.delayMs !== undefined) opts.delayMs = step.delayMs;
      if (step.abort !== undefined) opts.abort = step.abort;
      return { mock: opts };
    }
    case 'unmock':
      return { unmock: step.url ?? 'all' };
    case 'i18n': {
      const opts: Record<string, unknown> = {};
      if (step.locale !== undefined) opts.locale = step.locale;
      if (step.untranslated !== undefined) opts.untranslated = step.untranslated;
      if (step.date !== undefined) opts.date = step.date;
      if (step.dateStyle !== undefined) opts.dateStyle = step.dateStyle;
      if (step.number !== undefined) opts.number = step.number;
      if (step.currency !== undefined) opts.currency = step.currency;
      if (step.ignore !== undefined && step.ignore.length > 0) opts.ignore = step.ignore;
      if (step.pseudo !== undefined) opts.pseudo = step.pseudo;
      if (step.direction !== undefined) opts.direction = step.direction;
      if (Object.keys(opts).length === 0) return { i18n: {} };
      if (Object.keys(opts).length === 1 && opts.locale !== undefined) return { i18n: opts.locale };
      return { i18n: opts };
    }
    case 'network': {
      if (step.preset) {
        const overrides = networkOverrides(step, step.preset);
        if (Object.keys(overrides).length === 0) return { network: step.preset };
        return { network: { preset: step.preset, ...overrides } };
      }
      const opts: Record<string, unknown> = {};
      if (step.offline !== undefined) opts.offline = step.offline;
      if (step.latencyMs !== undefined) opts.latencyMs = step.latencyMs;
      if (step.downloadKbps !== undefined) opts.downloadKbps = step.downloadKbps;
      if (step.uploadKbps !== undefined) opts.uploadKbps = step.uploadKbps;
      if (Object.keys(opts).length === 0) return { network: 'reset' };
      if (Object.keys(opts).length === 1 && opts.offline === true) return { network: 'offline' };
      return { network: opts };
    }
    case 'a11y': {
      const opts: Record<string, unknown> = {};
      if (step.rules && step.rules.length > 0) opts.rules = step.rules;
      if (step.ignore && step.ignore.length > 0) opts.ignore = step.ignore;
      if (step.wcag !== undefined) opts.wcag = step.wcag;
      if (step.exclude && step.exclude.length > 0) opts.exclude = step.exclude;
      return { a11y: opts };
    }
    case 'performance': {
      const opts: Record<string, unknown> = {};
      for (const key of ['maxLoadMs', 'maxDomContentLoadedMs', 'maxDurationMs', 'maxRequests', 'maxTransferBytes'] as const) {
        if (step[key] !== undefined) opts[key] = step[key];
      }
      return { performance: opts };
    }
    case 'visual': {
      const opts: Record<string, unknown> = {};
      if (step.threshold !== undefined) opts.threshold = step.threshold;
      if (step.mask !== undefined) opts.mask = step.mask;
      if (step.clip !== undefined) opts.clip = step.clip;
      return { visual: Object.keys(opts).length > 0 ? { name: step.name, ...opts } : step.name };
    }
    case 'use':
      return { use: step.vars ? { module: step.module, vars: step.vars } : step.module };
    case 'email': {
      const opts: Record<string, unknown> = {};
      if (step.name !== 'email') opts.name = step.name;
      if (step.to !== undefined) opts.to = step.to;
      if (step.from !== undefined) opts.from = step.from;
      if (step.subject !== undefined) opts.subject = step.subject;
      if (step.regex !== undefined) opts.regex = step.regex;
      if (step.timeoutMs !== undefined) opts.timeoutMs = step.timeoutMs;
      return { email: opts };
    }
    case 'sms': {
      const opts: Record<string, unknown> = {};
      if (step.name !== 'sms') opts.name = step.name;
      if (step.from !== undefined) opts.from = step.from;
      if (step.regex !== undefined) opts.regex = step.regex;
      if (step.timeoutMs !== undefined) opts.timeoutMs = step.timeoutMs;
      return { sms: opts };
    }
    case 'act':
      return { act: step.prompt };
    case 'tap':
      return { tap: step.prompt };
    case 'input':
      return { input: { prompt: step.prompt, value: step.value } };
    case 'assert':
      return { assert: step.prompt };
    case 'query':
      return { query: { prompt: step.prompt, name: step.name } };
  }
}

/** Steps that make sense for AI planning on each platform, for prompts and help text. */
export function stepsForPlatform(platform: Platform): string[] {
  if (platform === 'web' || platform === 'electron') {
    return STEP_NAMES.filter(
      (s) => !['launch', 'visual', 'use', 'email', 'sms', 'request', 'mock', 'unmock', 'network', 'i18n', 'a11y', 'performance'].includes(s),
    );
  }
  return ['launch', 'wait', 'act', 'tap', 'input', 'assert', 'query'];
}

export function describeStep(step: Step): string {
  switch (step.kind) {
    case 'goto':
      return `open ${step.url}`;
    case 'launch':
      return `launch ${step.target}`;
    case 'click':
      return `click ${step.selector}`;
    case 'fill':
      return `fill ${step.selector} = "${step.value}"`;
    case 'select':
      return `select ${step.selector} = "${step.value}"`;
    case 'upload':
      return `upload ${step.files.join(', ')} into ${step.selector}`;
    case 'download':
      return `download after click ${step.selector}`;
    case 'drag':
      return `drag ${step.from} → ${step.to}`;
    case 'press':
      return `press ${step.key}`;
    case 'expectText':
      return `expect text "${step.text}"`;
    case 'expectNotText':
      return `expect no text "${step.text}"`;
    case 'expectVisible':
      return `expect visible ${step.selector}`;
    case 'expectHidden':
      return `expect hidden ${step.selector}`;
    case 'wait':
      return `wait ${step.ms}ms`;
    case 'request': {
      const checks = [
        step.expectStatus !== undefined ? `status ${Array.isArray(step.expectStatus) ? step.expectStatus.join('/') : step.expectStatus}` : '',
        step.expectBody !== undefined ? `body contains "${step.expectBody}"` : '',
        step.expectJson !== undefined ? 'JSON match' : '',
      ].filter(Boolean);
      return `${step.method} ${step.url}${checks.length > 0 ? ` (${checks.join(', ')})` : ''}`;
    }
    case 'mock':
      return `mock ${step.method ? `${step.method} ` : ''}${step.url}${step.abort ? ' → abort' : ` → status ${step.status ?? 200}`}${step.delayMs ? ` after ${step.delayMs}ms` : ''}`;
    case 'unmock':
      return step.url ? `remove network mock ${step.url}` : 'remove network mocks';
    case 'i18n': {
      const parts = [
        step.locale ? `locale ${step.locale}` : '',
        step.untranslated === false ? 'no untranslated scan' : '',
        step.date ? `date ${step.date}` : '',
        step.number !== undefined ? `number ${step.number}` : '',
        step.currency ? `currency ${step.currency.amount} ${step.currency.code}` : '',
        step.pseudo ? 'pseudo-locale text' : '',
        step.direction ? `direction ${step.direction}` : '',
      ].filter(Boolean);
      return `internationalization check${parts.length > 0 ? ` (${parts.join(', ')})` : ''}`;
    }
    case 'network':
      return describeNetwork(step, step.preset);
    case 'a11y': {
      const parts: string[] = [];
      if (step.rules && step.rules.length > 0) parts.push(`only ${step.rules.join(', ')}`);
      if (step.ignore && step.ignore.length > 0) parts.push(`skip ${step.ignore.join(', ')}`);
      if (step.wcag) parts.push(`WCAG ${step.wcag.toUpperCase()}`);
      if (step.exclude && step.exclude.length > 0) parts.push(`exclude ${step.exclude.join(', ')}`);
      return `accessibility check${parts.length > 0 ? ` (${parts.join('; ')})` : ''}`;
    }
    case 'performance': {
      const limits = [
        step.maxLoadMs !== undefined ? `load ≤ ${step.maxLoadMs}ms` : '',
        step.maxDomContentLoadedMs !== undefined ? `DOMContentLoaded ≤ ${step.maxDomContentLoadedMs}ms` : '',
        step.maxDurationMs !== undefined ? `duration ≤ ${step.maxDurationMs}ms` : '',
        step.maxRequests !== undefined ? `requests ≤ ${step.maxRequests}` : '',
        step.maxTransferBytes !== undefined ? `transfer ≤ ${step.maxTransferBytes}B` : '',
      ].filter(Boolean);
      return `performance check${limits.length > 0 ? ` (${limits.join(', ')})` : ''}`;
    }
    case 'visual': {
      const extras: string[] = [];
      if (step.mask && step.mask.length > 0) extras.push(`${step.mask.length} masked`);
      if (step.clip) extras.push(`clip ${step.clip.width}x${step.clip.height} at ${step.clip.x},${step.clip.y}`);
      return `visual: ${step.name}${step.threshold !== undefined ? ` (max ${step.threshold}% diff)` : ''}${extras.length > 0 ? ` (${extras.join(', ')})` : ''}`;
    }
    case 'use':
      return `use module ${step.module}${step.vars ? ` (${Object.entries(step.vars).map(([k, v]) => `${k}=${v}`).join(', ')})` : ''}`;
    case 'email': {
      const filters = [step.to ? `to ${step.to}` : '', step.subject ? `subject "${step.subject}"` : ''].filter(Boolean);
      return `wait for email "${step.name}"${filters.length > 0 ? ` (${filters.join(', ')})` : ''}${step.regex ? ' and extract it' : ''}`;
    }
    case 'sms':
      return `wait for SMS "${step.name}"${step.from ? ` (from ${step.from})` : ''}${step.regex ? ' and extract it' : ''}`;
    case 'act':
      return `act: ${step.prompt}`;
    case 'tap':
      return `tap: ${step.prompt}`;
    case 'input':
      return `input "${step.value}" into: ${step.prompt}`;
    case 'assert':
      return `assert: ${step.prompt}`;
    case 'query':
      return `query "${step.name}": ${step.prompt}`;
  }
}

export function slugify(text: string): string {
  const s = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return s || 'test';
}

export function isPlainTestFile(file: string): boolean {
  return /\.txt$/i.test(file);
}

export function assertYamlOutput(file: string): void {
  if (!/\.ya?ml$/i.test(file)) throw new Error('The output file must end in .yaml or .yml.');
}

const PLAIN_OPEN = /^(?:open|go to|visit)\s+(\S+)\s*$/i;
const PLAIN_CHECK =
  /^(?:(?:check|verify|assert|expect|ensure|confirm|validate)\b|make\s+sure\b|(?:the|it|there)\b.*\bshould\s+(?:be|show|have|contain|appear|display|say|match|equal|not)\b)/i;
const YAML_KEYS = new Set([
  ...STEP_NAMES.map((name) => name.toLowerCase()),
  'steps', 'name', 'platform', 'target', 'url', 'engine', 'timeoutms', 'cache', 'vars',
  'prompt', 'secret', 'viewport', 'mask', 'clip', 'threshold', 'deviceid', 'appid',
  'bundleid', 'wdahost', 'wdaport', 'apppath', 'executable', 'args', 'displayid', 'headless',
  'tags', 'cases', 'casename', 'browser', 'locale', 'timezone', 'before', 'after', 'setup', 'cleanup',
  'method', 'headers', 'body', 'json', 'save', 'expectstatus', 'expectbody', 'expectjson',
  'status', 'delayms', 'abort', 'rules', 'maxloadms', 'maxdomcontentloadedms',
  'maxdurationms', 'maxrequests', 'maxtransferbytes',
]);

function looksLikeYaml(line: string): boolean {
  // Detect block keys and flow collections, including quoted keys and numbered list items.
  if (/^(?:---|\.\.\.)(?:\s|$)|^\{(?!\{)|^\[/.test(line)) return true;
  const key = /^["']?([\w-]+)["']?\s*:/.exec(line);
  return !!key && YAML_KEYS.has(key[1].toLowerCase());
}

function looksLikePage(value: string): boolean {
  return (
    /^(?:https?:\/\/|file:\/\/|\.{1,2}\/|\/)\S*$/i.test(value) ||
    /^[\w./-]+\.html?(?:[?#].*)?$/i.test(value)
  );
}

function stripBullet(line: string): string {
  return line.replace(/^(?:[-*•]|\d+[.)])\s+/, '').trim();
}

/** True when the text has a page line, so a .txt file is a plain-English test and not an upload fixture. */
function looksLikePlainTestText(rawText: string): boolean {
  const text = rawText.replace(/^\uFEFF/, '');
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
  if (lines.length === 0) return false;
  // A YAML test saved with a .txt name is a test (and parsePlainEnglish rejects it loudly).
  if (/^platform:\s*\S+/m.test(text) && /^steps:\s*$/m.test(text)) return true;
  return lines.some((line) => {
    const m = stripBullet(line).match(PLAIN_OPEN);
    // Discovery must not depend on a worker's environment. Validate the resolved URL at load time.
    return !!m && (looksLikePage(m[1]) || /^\{\{env\.[\w.-]+\}\}/.test(m[1]));
  });
}

function looksLikePlainTestFile(file: string): boolean {
  try {
    if (fs.statSync(file).size > 1_000_000) return false;
    return looksLikePlainTestText(fs.readFileSync(file, 'utf8'));
  } catch {
    return false;
  }
}

/**
 * Plain-English tests: one step per line.
 * - First "Open <url>" line sets the start page (an .html path or a full URL).
 * - Lines that start with Check / Verify / Assert / Expect / Ensure / Confirm / Validate,
 *   or a plain "... should ..." statement, become AI checks.
 * - Every other line becomes an AI action.
 * - YAML lines are rejected, so a YAML test saved as .txt cannot turn into AI actions.
 */
export function parsePlainEnglish(rawText: string, file: string): TestSpec {
  const text = rawText.replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);
  let targetUrl: string | undefined;
  const steps: Step[] = [];
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i].trim();
    if (!rawLine || rawLine.startsWith('#')) continue;
    const line = stripBullet(substituteString(rawLine, {}));
    // An explicit "assert: ..." line is an assertion, with or without a list bullet.
    const explicitAssert = line.match(/^assert\s*:\s*(.+)$/i);
    if (targetUrl && explicitAssert) {
      steps.push({ kind: 'assert', prompt: explicitAssert[1].trim() });
      continue;
    }
    if (looksLikeYaml(line)) {
      throw new Error(
        `${file}: line ${i + 1} looks like YAML (${JSON.stringify(rawLine.slice(0, 80))}). Plain-English .txt tests use one line per step, for example "Check the cart shows 1 item." Use a .yaml file for YAML steps.`,
      );
    }
    const open = line.match(PLAIN_OPEN);
    if (open && looksLikePage(open[1])) {
      if (targetUrl === undefined) targetUrl = open[1];
      else steps.push({ kind: 'goto', url: open[1] });
      continue;
    }
    if (!targetUrl) {
      throw new Error(`${file}: line ${i + 1}: start with a line like "Open https://example.com" or "Open ./shop.html" before any steps.`);
    }
    if (PLAIN_CHECK.test(line)) {
      steps.push({ kind: 'assert', prompt: line });
    } else {
      steps.push({ kind: 'act', prompt: line });
    }
  }
  if (!targetUrl) {
    throw new Error(
      `${file}: start with a line like "Open http://127.0.0.1:8799/index.html" (or a relative path) so RUVI knows which page to test.`,
    );
  }
  if (steps.length === 0) {
    throw new Error(`${file}: write at least one plain-English step after the page URL.`);
  }
  const stem = path.basename(file).replace(/\.txt$/i, '').replace(/[-_]+/g, ' ').trim();
  const name = stem ? stem.charAt(0).toUpperCase() + stem.slice(1) : 'Plain test';
  return {
    name,
    platform: 'web',
    target: { url: targetUrl },
    steps,
    file: path.resolve(file),
    dir: path.dirname(path.resolve(file)),
  };
}

export function parseSpec(text: string, file: string): TestSpec {
  if (isPlainTestFile(file)) return parsePlainEnglish(text, file);
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (err) {
    throw new Error(`Cannot parse YAML in ${file}: ${(err as Error).message}`);
  }
  const root = needObject(doc, `Test file ${file}`);
  const platform = root.platform;
  if (typeof platform !== 'string' || !PLATFORMS.includes(platform as Platform)) {
    throw new Error(
      `${file}: "platform" must be one of: ${PLATFORMS.join(', ')}.`,
    );
  }
  if (!Array.isArray(root.steps) || root.steps.length === 0) {
    throw new Error(`${file}: "steps" must be a non-empty list.`);
  }
  // An empty YAML "target:" (for example only comments below it) means "no options".
  const target: TargetConfig =
    root.target === undefined || root.target === null
      ? {}
      : (needObject(root.target, `${file}: target`) as TargetConfig);
  const TARGET_KEYS = new Set([
    'url', 'deviceId', 'appId', 'bundleId', 'wdaHost', 'wdaPort', 'appPath', 'executable',
    'args', 'displayId', 'headless', 'viewport',
  ]);
  for (const key of Object.keys(target)) {
    if (!TARGET_KEYS.has(key)) {
      throw new Error(`${file}: unknown "target" field "${key}". Allowed: ${[...TARGET_KEYS].join(', ')}.`);
    }
  }
  const name =
    typeof root.name === 'string' && root.name.trim() !== ''
      ? root.name
      : path.basename(file).replace(/\.ya?ml$/i, '');

  const parsedVars =
    root.vars !== undefined
      ? parseVars(root.vars, `${file}: vars`)
      : { values: {} as Record<string, string>, secretKeys: [] as string[] };

  const spec: TestSpec = {
    name,
    platform: platform as Platform,
    target,
    // Resolve {{env.NAME}} (from the environment or .env) before parsing steps.
    steps: root.steps.map((step, i) => parseStep(substituteDeep(step, {}), i)),
    file: path.resolve(file),
    dir: path.dirname(path.resolve(file)),
  };
  if (Object.keys(parsedVars.values).length > 0) spec.vars = parsedVars.values;
  const secretValues = parsedVars.secretKeys
    .map((key) => parsedVars.values[key])
    .filter((v): v is string => typeof v === 'string' && v.length > 0);
  if (secretValues.length > 0) spec.secrets = secretValues;

  if (root.browser !== undefined) {
    if (typeof root.browser !== 'string' || !BROWSERS.includes(root.browser as BrowserName)) {
      throw new Error(`${file}: "browser" must be one of: ${BROWSERS.join(', ')}.`);
    }
    if (platform !== 'web' && platform !== 'electron') {
      throw new Error(`${file}: "browser" is only for platform web or electron.`);
    }
    if (platform === 'electron' && root.browser !== 'chromium') {
      throw new Error(`${file}: Electron tests only support browser "chromium".`);
    }
    spec.browser = root.browser as BrowserName;
  }

  if (root.locale !== undefined) {
    if (!['web', 'electron', 'android', 'ios'].includes(platform)) {
      throw new Error(`${file}: "locale" is only for web, Electron, Android and iOS.`);
    }
    spec.locale = normalizeLocale(root.locale, `${file}: locale`);
  }
  if (root.timezone !== undefined) {
    if (platform !== 'web') throw new Error(`${file}: "timezone" is only for platform web.`);
    spec.timezone = normalizeTimezone(root.timezone, `${file}: timezone`);
  }

  if (root.tags !== undefined) {
    const list = Array.isArray(root.tags) ? root.tags : [root.tags];
    const tags = list.map((tag, i) => needString(tag, `${file}: tags[${i}]`).trim());
    const unique = [...new Set(tags.filter(Boolean))];
    if (unique.length === 0) throw new Error(`${file}: "tags" needs at least one tag.`);
    spec.tags = unique;
  }

  if (root.cases !== undefined) {
    if (!Array.isArray(root.cases) || root.cases.length === 0) {
      throw new Error(`${file}: "cases" must be a non-empty list of variable sets.`);
    }
    spec.cases = root.cases.map((item, i) => {
      const obj = needObject(item, `${file}: cases[${i}]`);
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (v === undefined || v === null || typeof v === 'object') {
          throw new Error(`${file}: cases[${i}].${k} needs a text, number or boolean value.`);
        }
        out[k] = String(v);
      }
      return out;
    });
  }

  const parseHook = (key: 'before' | 'after', alias: string): Step[] | undefined => {
    const hasMain = root[key] !== undefined;
    const hasAlias = root[alias] !== undefined;
    if (!hasMain && !hasAlias) return undefined;
    if (hasMain && hasAlias) throw new Error(`${file}: use "${key}" or "${alias}", not both.`);
    const value = hasMain ? root[key] : root[alias];
    if (!Array.isArray(value) || value.length === 0) {
      throw new Error(`${file}: "${key}" must be a non-empty list of steps.`);
    }
    return value.map((step, i) => parseStep(substituteDeep(step, {}), i));
  };
  const before = parseHook('before', 'setup');
  if (before) spec.before = before;
  const after = parseHook('after', 'cleanup');
  if (after) spec.after = after;

  // Without data-driven cases, fill top-level vars now. With cases, fill them in
  // expandSpecCases() after each case overlays its own values.
  if (spec.vars && !spec.cases) {
    spec.steps = substituteDeep(spec.steps, spec.vars) as Step[];
    if (spec.before) spec.before = substituteDeep(spec.before, spec.vars) as Step[];
    if (spec.after) spec.after = substituteDeep(spec.after, spec.vars) as Step[];
  }

  if (typeof root.timeoutMs === 'number' && root.timeoutMs > 0) {
    spec.timeoutMs = root.timeoutMs;
  }
  if (typeof root.cache === 'boolean') spec.cache = root.cache;
  if (root.engine !== undefined) {
    if (typeof root.engine !== 'string' || !ENGINES.includes(root.engine as Engine)) {
      throw new Error(`${file}: "engine" must be one of: ${ENGINES.join(', ')}.`);
    }
    if (root.engine === 'maestro' && platform !== 'android' && platform !== 'ios') {
      throw new Error(`${file}: engine "maestro" is only for platform android or ios.`);
    }
    spec.engine = root.engine as Engine;
  }
  return spec;
}

/** Expand data-driven cases into one spec per case. Returns the spec unchanged when it has no cases. */
export function expandSpecCases(spec: TestSpec): TestSpec[] {
  if (!spec.cases || spec.cases.length === 0) return [spec];
  return spec.cases.map((rawCase, index) => {
    const caseName = rawCase.caseName;
    const label = typeof caseName === 'string' && caseName.trim() !== '' ? caseName.trim() : `case ${index + 1}`;
    const caseVars: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawCase)) {
      if (k === 'caseName') continue;
      caseVars[k] = v;
    }
    const vars: Record<string, string> = { ...(spec.vars ?? {}), ...caseVars };
    const clone: TestSpec = {
      ...spec,
      vars,
      cases: undefined,
      caseLabel: label,
      name: `${spec.name} (${label})`,
      steps: substituteDeep(spec.steps, vars) as Step[],
    };
    clone.target = substituteDeep(spec.target, vars) as TargetConfig;
    if (spec.before) clone.before = substituteDeep(spec.before, vars) as Step[];
    if (spec.after) clone.after = substituteDeep(spec.after, vars) as Step[];
    // A module argument marked secret may still be a template until this case
    // overrides the generated defaults. Mask the same value that reaches the step.
    if (spec.secrets) clone.secrets = spec.secrets.map(value => substituteString(value, vars));
    return clone;
  });
}

function findModuleFile(name: string, specDir: string, cwd: string): string | undefined {
  for (const dir of [path.join(specDir, 'modules'), path.join(cwd, 'modules')]) {
    for (const ext of ['.yaml', '.yml']) {
      const file = path.join(dir, `${name}${ext}`);
      if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
    }
  }
  return undefined;
}

interface ModuleDef {
  vars: Record<string, string>;
  secretVars: string[];
  steps: unknown[];
}

function loadModule(name: string, specDir: string, cwd: string, dependencies?: Set<string>): ModuleDef {
  const file = findModuleFile(name, specDir, cwd);
  if (!file) {
    throw new Error(
      `Module "${name}" was not found. Put the steps in "modules/${name}.yaml" (next to the tests folder, in its "modules" folder, or in ./modules).`,
    );
  }
  dependencies?.add(file);
  let doc: Record<string, unknown>;
  try {
    doc = needObject(parse(fs.readFileSync(file, 'utf8')), `Module ${file}`);
  } catch (err) {
    throw new Error(`Cannot parse module ${file}: ${(err as Error).message}`);
  }
  const parsedVars = doc.vars !== undefined ? parseVars(doc.vars, `Module ${file}: vars`) : { values: {}, secretKeys: [] };
  if (!Array.isArray(doc.steps) || doc.steps.length === 0) {
    throw new Error(`Module ${file}: "steps" must be a non-empty list.`);
  }
  return { vars: parsedVars.values, secretVars: parsedVars.secretKeys, steps: doc.steps };
}

/** Replace `use` steps with the module steps (and fill {{var}} values). */
function expandSteps(
  rawSteps: unknown[],
  specDir: string,
  outerVars: Record<string, string>,
  outerSecrets: Set<string>,
  secretsOut: Set<string>,
  depth: number,
  stack: string[],
  file: string,
  cwd: string,
  dependencies?: Set<string>,
): unknown[] {
  const out: unknown[] = [];
  for (let i = 0; i < rawSteps.length; i++) {
    const raw = rawSteps[i];
    const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined;
    const keys = obj ? Object.keys(obj) : [];
    if (obj && keys.length === 1 && keys[0] === 'use') {
      if (depth >= 5) throw new Error(`${file}: "use" modules are nested too deep (max 5 levels).`);
      const u = obj.use;
      let name: string;
      let callVars: Record<string, string> = {};
      let callSecrets: string[] = [];
      if (typeof u === 'string') {
        name = needModuleName(u, `${file}: step ${i + 1} (use)`);
      } else {
        const m = needObject(u, `${file}: step ${i + 1} (use)`);
        name = needModuleName(needString(m.module ?? m.name, `${file}: step ${i + 1} (use.module)`), `${file}: step ${i + 1} (use.module)`);
        if (m.vars !== undefined) {
          const parsed = parseVars(m.vars, `${file}: step ${i + 1} (use.vars)`);
          callVars = parsed.values;
          callSecrets = parsed.secretKeys;
        }
      }
      if (stack.includes(name)) {
        throw new Error(`${file}: module "${name}" uses itself (${[...stack, name].join(' → ')}).`);
      }
      const mod = loadModule(name, specDir, cwd, dependencies);
      const vars: Record<string, string> = { ...outerVars, ...mod.vars, ...callVars };
      const secretNames = new Set([...outerSecrets, ...mod.secretVars, ...callSecrets]);
      for (const key of Object.keys(vars)) vars[key] = substituteString(vars[key], vars);
      for (const key of secretNames) {
        if (vars[key] !== undefined) secretsOut.add(vars[key]);
      }
      const filled = mod.steps.map((s) => substituteDeep(s, vars));
      out.push(...expandSteps(filled, specDir, vars, secretNames, secretsOut, depth + 1, [...stack, name], file, cwd, dependencies));
    } else {
      out.push(substituteDeep(raw, outerVars));
    }
  }
  return out;
}

/** Optionally collect the absolute paths of all modules read during expansion. */
export function loadSpec(file: string, dependencies?: Set<string>, cwd = process.cwd()): TestSpec {
  if (!fs.existsSync(file)) throw new Error(`Test file not found: ${file}`);
  const text = fs.readFileSync(file, 'utf8');
  const spec = parseSpec(text, file);
  if (spec.steps.some((s) => s.kind === 'use')) {
    let rawSteps: unknown;
    try {
      rawSteps = (parse(text) as { steps?: unknown })?.steps;
    } catch (err) {
      throw new Error(`Cannot parse YAML in ${file}: ${(err as Error).message}`);
    }
    if (!Array.isArray(rawSteps)) throw new Error(`${file}: "steps" must be a non-empty list.`);
    const secrets = new Set<string>(spec.secrets ?? []);
    // With cases, leave case variables as templates; expandSpecCases() fills them per case.
    const outerVars = spec.cases ? {} : spec.vars ?? {};
    const expanded = expandSteps(rawSteps, spec.dir, outerVars, new Set(), secrets, 0, [], path.resolve(file), cwd, dependencies);
    if (expanded.length === 0) throw new Error(`${file}: the steps list is empty after expanding modules.`);
    spec.steps = expanded.map((step, i) => parseStep(step, i));
    if (secrets.size > 0) spec.secrets = [...secrets].filter((v) => v.length > 0);
  }
  // Resolve module templates first. Only referenced defaults belong to the spec:
  // regenerating unrelated fake data must not invalidate saved verification hashes.
  const templates = JSON.stringify([spec.target, spec.before, spec.steps, spec.after, spec.vars, spec.cases]);
  if (templates.includes('{{')) {
    const defaults = loadDataVars(cwd);
    const used: Record<string, string> = {};
    for (const [, key] of templates.matchAll(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g)) {
      if (Object.hasOwn(defaults, key) && !Object.hasOwn(spec.vars ?? {}, key)) used[key] = defaults[key];
    }
    if (Object.keys(used).length) {
      const vars = { ...used, ...spec.vars };
      spec.vars = vars;
      if (spec.cases) {
        spec.cases = substituteDeep(spec.cases, vars) as TestSpec['cases'];
      } else {
        spec.steps = substituteDeep(spec.steps, vars) as Step[];
        if (spec.secrets) spec.secrets = spec.secrets.map(value => substituteString(value, vars));
        spec.target = substituteDeep(spec.target, vars) as TargetConfig;
        if (spec.before) spec.before = substituteDeep(spec.before, vars) as Step[];
        if (spec.after) spec.after = substituteDeep(spec.after, vars) as Step[];
      }
    }
  }
  return spec;
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'runs', '.ruvi', 'modules']);

export function findTestFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path.join(current, entry.name));
      } else if (/\.(ya?ml|txt)$/i.test(entry.name)) {
        const abs = path.join(current, entry.name);
        // A .txt file is a plain-English test only when it has an Open page line.
        // Ordinary .txt upload fixtures must not break a test folder.
        if (!/\.txt$/i.test(entry.name) || looksLikePlainTestFile(abs)) out.push(abs);
      }
    }
  };
  walk(dir);
  return out.sort();
}

/** Prefer a populated tests directory. A source checkout also has Node tests in ./tests. */
export function defaultTestsDir(cwd = process.cwd()): string {
  const fromEnv = process.env.RUVI_TESTS_DIR;
  if (fromEnv) return path.resolve(cwd, fromEnv);
  const tests = path.join(cwd, 'tests');
  const examples = path.join(cwd, 'examples/tests');
  if (!fs.existsSync(examples) || findTestFiles(tests).length) return tests;
  return findTestFiles(examples).length ? examples : tests;
}
