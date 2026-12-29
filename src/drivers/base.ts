import type { A11yIssue, A11yOptions } from '../core/a11y.js';
import type { I18nIssue, I18nRequest } from '../core/i18n.js';
import type { PerformanceMetrics } from '../core/performance.js';
import type { AppSnapshot, BrowserName, HealInfo, Platform, TargetConfig, VisualClip } from '../core/types.js';

export interface DriverContext {
  runDir: string;
  artifactsDir: string;
  timeoutMs: number;
  headed?: boolean;
  video?: boolean;
  /** Browser for web runs. Default chromium. */
  browser?: BrowserName;
  /** Browser language for web runs, for example "de-DE". */
  locale?: string;
  /** Browser time zone for web runs, for example "Europe/Berlin". */
  timezoneId?: string;
  /** Record a Playwright trace (artifacts/trace.zip). */
  trace?: boolean;
  onLog: (line: string) => void;
}

export interface NetworkConditions {
  offline?: boolean;
  latencyMs?: number;
  downloadKbps?: number;
  uploadKbps?: number;
}

export interface MockRule {
  url: string;
  method?: string;
  status?: number;
  body?: string;
  json?: unknown;
  headers?: Record<string, string>;
  delayMs?: number;
  abort?: boolean;
}

/**
 * One driver drives one app on one platform.
 * Deterministic methods are optional: mobile and desktop drivers only support AI steps.
 */
export interface Driver {
  platform: Platform;
  init(target: TargetConfig, specDir: string, ctx: DriverContext): Promise<void>;
  close(): Promise<void>;
  screenshot(): Promise<Buffer | undefined>;
  hasAi(): boolean;

  goto?(url: string): Promise<void>;
  launch?(target: string): Promise<void>;
  click?(selector: string): Promise<void>;
  fill?(selector: string, value: string): Promise<void>;
  select?(selector: string, value: string): Promise<void>;
  /** Set files on a file input. Files are resolved from the test file folder. */
  upload?(selector: string, files: string[]): Promise<void>;
  /** Click a selector that starts a download; saves the file under artifacts/downloads and returns its run-relative path. */
  download?(selector: string): Promise<{ file: string; name: string }>;
  drag?(from: string, to: string): Promise<void>;
  press?(key: string): Promise<void>;
  expectText?(text: string): Promise<void>;
  expectNotText?(text: string): Promise<void>;
  expectVisible?(selector: string): Promise<void>;
  expectHidden?(selector: string): Promise<void>;

  /** Web and Electron: install a network mock for matching requests. */
  mock?(rule: MockRule): Promise<void>;
  /** Web and Electron: remove one mock (or all mocks when url is omitted). */
  unmock?(url?: string): Promise<void>;
  /** Web and Electron: set network conditions (offline, latency, speed limits). */
  network?(conditions: NetworkConditions): Promise<void>;
  /** Web, Electron, Android and iOS: run built-in accessibility checks. */
  a11yAudit?(options?: A11yOptions): Promise<A11yIssue[]>;
  /** Web and Electron: run internationalization checks on the page. */
  i18nAudit?(request: I18nRequest): Promise<I18nIssue[]>;
  /** Web and Electron: read navigation and resource timing. */
  performance?(): Promise<PerformanceMetrics>;
  /** Web and Electron: current URL and visible text, used for failure diagnosis. */
  pageState?(): Promise<{ url: string; text: string } | undefined>;

  aiAct?(prompt: string): Promise<void>;
  aiTap?(prompt: string): Promise<void>;
  aiInput?(prompt: string, value: string): Promise<void>;
  aiAssert?(prompt: string): Promise<void>;
  aiQuery?(prompt: string): Promise<unknown>;

  /** Web and Electron: screenshot with optional masked elements and a clipped region, for `visual` steps. */
  visualScreenshot?(opts: { mask?: string[]; clip?: VisualClip }): Promise<Buffer | undefined>;
  /** Web only: a compact snapshot of the page for AI planning and test generation. */
  snapshot?(): Promise<AppSnapshot | undefined>;
  /** Web only: suggest a working replacement for a failed selector. */
  heal?(kind: string, selector: string, error: string): Promise<HealInfo | undefined>;
}
