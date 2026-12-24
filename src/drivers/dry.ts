import type { A11yIssue } from '../core/a11y.js';
import type { PerformanceMetrics } from '../core/performance.js';
import type { Platform } from '../core/types.js';
import type { Driver, MockRule } from './base.js';

/**
 * Dry-run driver: checks the flow, spec, cache and report without touching an app.
 * Every step "passes" as simulated. It never proves app behavior.
 */
export class DryDriver implements Driver {
  readonly platform: Platform;

  constructor(platform: Platform) {
    this.platform = platform;
  }

  async init(): Promise<void> {
    // nothing to start
  }

  async close(): Promise<void> {
    // nothing to stop
  }

  async screenshot(): Promise<Buffer | undefined> {
    return undefined;
  }

  hasAi(): boolean {
    return true;
  }

  async goto(): Promise<void> {}
  async launch(): Promise<void> {}
  async click(): Promise<void> {}
  async fill(): Promise<void> {}
  async select(): Promise<void> {}
  async upload(): Promise<void> {}
  async drag(): Promise<void> {}
  async download(): Promise<{ file: string; name: string }> {
    return { file: 'artifacts/downloads/dry-run.txt', name: 'dry-run.txt' };
  }
  async press(): Promise<void> {}
  async expectText(): Promise<void> {}
  async expectNotText(): Promise<void> {}
  async expectVisible(): Promise<void> {}
  async expectHidden(): Promise<void> {}
  async aiAct(): Promise<void> {}
  async aiTap(): Promise<void> {}
  async aiInput(): Promise<void> {}
  async aiAssert(): Promise<void> {}
  async aiQuery(): Promise<unknown> {
    return '(dry-run)';
  }
  async mock(_rule: MockRule): Promise<void> {}
  async unmock(): Promise<void> {}
  async a11yAudit(): Promise<A11yIssue[]> {
    return [];
  }
  async performance(): Promise<PerformanceMetrics> {
    return {
      url: '(dry-run)',
      loadMs: 0,
      domContentLoadedMs: 0,
      ttfbMs: 0,
      durationMs: 0,
      requests: 0,
      transferBytes: 0,
    };
  }
  async pageState(): Promise<{ url: string; text: string } | undefined> {
    return undefined;
  }
}
