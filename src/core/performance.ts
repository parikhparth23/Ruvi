import type { Page } from 'playwright';

export interface PerformanceMetrics {
  url: string;
  /** Time from navigation start to the load event (ms). */
  loadMs: number;
  domContentLoadedMs: number;
  ttfbMs: number;
  durationMs: number;
  requests: number;
  transferBytes: number;
}

export interface PerformanceThresholds {
  maxLoadMs?: number;
  maxDomContentLoadedMs?: number;
  maxDurationMs?: number;
  maxRequests?: number;
  maxTransferBytes?: number;
}

/** Read browser navigation and resource timing for the current page. */
export async function readPerformance(page: Page): Promise<PerformanceMetrics> {
  return await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    const round = (n: number | undefined) => Math.max(0, Math.round(Number.isFinite(n) ? Number(n) : 0));
    const transfer = resources.reduce((sum, r) => sum + (Number(r.transferSize) || 0), 0) + (Number(nav?.transferSize) || 0);
    return {
      url: location.href,
      loadMs: round(nav?.loadEventEnd ?? nav?.duration),
      domContentLoadedMs: round(nav?.domContentLoadedEventEnd),
      ttfbMs: round(nav?.responseStart),
      durationMs: round(nav?.duration),
      requests: resources.length + 1,
      transferBytes: Math.round(transfer),
    };
  });
}

/** Return the thresholds that the metrics exceed. */
export function performanceViolations(metrics: PerformanceMetrics, limits: PerformanceThresholds): string[] {
  const out: string[] = [];
  const check = (value: number, max: number | undefined, label: string) => {
    if (max !== undefined && value > max) out.push(`${label} ${value} > ${max}`);
  };
  check(metrics.loadMs, limits.maxLoadMs, 'load time (ms)');
  check(metrics.domContentLoadedMs, limits.maxDomContentLoadedMs, 'DOMContentLoaded (ms)');
  check(metrics.durationMs, limits.maxDurationMs, 'page timing duration (ms)');
  check(metrics.requests, limits.maxRequests, 'request count');
  check(metrics.transferBytes, limits.maxTransferBytes, 'transfer size (bytes)');
  return out;
}

export function formatPerformance(metrics: PerformanceMetrics): string {
  const kb = Math.round((metrics.transferBytes / 1024) * 10) / 10;
  return `load ${metrics.loadMs} ms · DOMContentLoaded ${metrics.domContentLoadedMs} ms · TTFB ${metrics.ttfbMs} ms · ${metrics.requests} request(s) · ${kb} KB`;
}
