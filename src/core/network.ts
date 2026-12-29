/**
 * Network condition presets for the `network` step.
 * Limits use latency in milliseconds and speeds in kilobits per second.
 */

export type NetworkPreset =
  | '5g'
  | '4g'
  | 'fast-wifi'
  | '3g'
  | 'slow-wifi'
  | 'slow-3g'
  | '2g'
  | 'offline'
  | 'airplane';

export interface NetworkConditionsInput {
  offline?: boolean;
  latencyMs?: number;
  downloadKbps?: number;
  uploadKbps?: number;
}

/** Chromium uses bytes per second and -1 for an unlimited connection. */
export const RESET_THROTTLE = { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 };

export function chromiumThrottle(conditions: NetworkConditionsInput) {
  const { latencyMs = 0, downloadKbps, uploadKbps } = conditions;
  if (latencyMs === 0 && downloadKbps === undefined && uploadKbps === undefined) return undefined;
  const bytes = (kbps?: number) => kbps === undefined ? -1 : Math.max(1, Math.round(kbps * 1000 / 8));
  return {
    offline: !!conditions.offline, latency: latencyMs,
    downloadThroughput: bytes(downloadKbps), uploadThroughput: bytes(uploadKbps),
  };
}

export const NETWORK_PRESETS: Record<NetworkPreset, NetworkConditionsInput> = {
  '5g': { latencyMs: 10, downloadKbps: 20000, uploadKbps: 10000 },
  '4g': { latencyMs: 50, downloadKbps: 10000, uploadKbps: 5000 },
  'fast-wifi': { latencyMs: 10, downloadKbps: 30000, uploadKbps: 15000 },
  '3g': { latencyMs: 100, downloadKbps: 1600, uploadKbps: 750 },
  'slow-wifi': { latencyMs: 200, downloadKbps: 1000, uploadKbps: 500 },
  'slow-3g': { latencyMs: 400, downloadKbps: 400, uploadKbps: 400 },
  '2g': { latencyMs: 300, downloadKbps: 250, uploadKbps: 50 },
  offline: { offline: true },
  airplane: { offline: true },
};

export const NETWORK_PRESET_NAMES = Object.keys(NETWORK_PRESETS) as NetworkPreset[];

export function isNetworkPreset(name: string): name is NetworkPreset {
  return Object.prototype.hasOwnProperty.call(NETWORK_PRESETS, name);
}

/** Conditions for a preset plus explicit overrides. Offline means no connection. */
export function resolveNetworkConditions(
  preset: NetworkPreset | undefined,
  overrides: NetworkConditionsInput = {},
): NetworkConditionsInput {
  const merged: NetworkConditionsInput = { ...(preset ? NETWORK_PRESETS[preset] : {}), ...overrides };
  if (merged.offline === true) return { offline: true };
  return merged;
}

/** Fields on a step that differ from the preset defaults. Undefined step values are skipped. */
export function networkOverrides(step: NetworkConditionsInput, preset: NetworkPreset): NetworkConditionsInput {
  const base = NETWORK_PRESETS[preset];
  const out: NetworkConditionsInput = {};
  for (const key of ['offline', 'latencyMs', 'downloadKbps', 'uploadKbps'] as const) {
    const value = step[key];
    if (value !== undefined && value !== base[key]) {
      (out as Record<string, number | boolean>)[key] = value;
    }
  }
  return out;
}

/** Human text for the current conditions, for example "online, latency 50ms". */
export function networkParts(step: NetworkConditionsInput): string[] {
  return [
    step.offline === true ? 'offline' : step.offline === false ? 'online' : '',
    step.latencyMs !== undefined ? `latency ${step.latencyMs}ms` : '',
    step.downloadKbps !== undefined ? `download ${step.downloadKbps} kbps` : '',
    step.uploadKbps !== undefined ? `upload ${step.uploadKbps} kbps` : '',
  ].filter(Boolean);
}

/** Describe a network step with or without a preset name. */
export function describeNetwork(step: NetworkConditionsInput, preset?: NetworkPreset): string {
  const parts = networkParts(step);
  if (preset) {
    const overrides = networkOverrides(step, preset);
    if (Object.keys(overrides).length === 0) {
      if (preset === 'offline' || preset === 'airplane') return `network: ${preset} (no connection)`;
      return `network: ${preset} (${parts.join(', ')})`;
    }
    return `network: ${preset}, ${parts.join(', ')}`;
  }
  return parts.length > 0 ? `network: ${parts.join(', ')}` : 'network: reset (online)';
}
