import { BROWSERS } from './spec.js';
import type { BrowserName, ViewportConfig } from './types.js';

/** Named viewport presets for responsive testing. */
export const VIEWPORT_PRESETS: Record<string, { width: number; height: number }> = {
  desktop: { width: 1280, height: 800 },
  tablet: { width: 768, height: 1024 },
  phone: { width: 375, height: 812 },
};

/** Accept "desktop", "tablet", "phone", or "WIDTHxHEIGHT" (for example 1440x900). */
export function parseViewport(text: string): ViewportConfig {
  const value = text.trim().toLowerCase();
  const preset = VIEWPORT_PRESETS[value];
  if (preset) return { name: value, width: preset.width, height: preset.height };
  const m = /^(\d{2,5})x(\d{2,5})$/.exec(value);
  if (!m) {
    throw new Error(`Invalid viewport "${text}". Use desktop, tablet, phone, or WIDTHxHEIGHT (for example 1440x900).`);
  }
  const width = Number(m[1]);
  const height = Number(m[2]);
  if (width < 100 || height < 100 || width > 10000 || height > 10000) {
    throw new Error(`Invalid viewport "${text}". Width and height must be from 100 to 10000.`);
  }
  return { width, height };
}

/** Parse a comma-separated list of viewports: --viewports desktop,tablet,phone. */
export function parseViewportList(text: string): ViewportConfig[] {
  const parts = text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) throw new Error('--viewports needs at least one viewport.');
  const out: ViewportConfig[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const vp = parseViewport(part);
    const key = `${vp.width}x${vp.height}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(vp);
  }
  return out;
}

/** Parse a comma-separated browser list for the browser matrix. */
export function parseBrowserList(text: string): BrowserName[] {
  const parts = text
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) throw new Error('--browser needs at least one browser.');
  const out: BrowserName[] = [];
  for (const part of parts) {
    if (!BROWSERS.includes(part as BrowserName)) {
      throw new Error(`Invalid browser "${part}". Use chromium, firefox, or webkit (comma-separated for a matrix).`);
    }
    if (!out.includes(part as BrowserName)) out.push(part as BrowserName);
  }
  return out;
}

export function viewportLabel(vp: ViewportConfig | undefined): string | undefined {
  if (!vp) return undefined;
  return vp.name ? vp.name : `${vp.width}x${vp.height}`;
}
