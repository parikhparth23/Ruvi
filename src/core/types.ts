export type Platform = 'web' | 'android' | 'ios' | 'desktop' | 'electron';

export type Engine = 'playwright' | 'midscene' | 'maestro';

export type BrowserName = 'chromium' | 'firefox' | 'webkit';

export interface PerformanceThresholds {
  maxLoadMs?: number;
  maxDomContentLoadedMs?: number;
  maxDurationMs?: number;
  maxRequests?: number;
  maxTransferBytes?: number;
}

export interface ViewportConfig {
  width: number;
  height: number;
  /** Optional preset name, for example "phone" or "tablet". */
  name?: string;
}

export interface TargetConfig {
  url?: string;
  deviceId?: string;
  appId?: string;
  bundleId?: string;
  wdaHost?: string;
  wdaPort?: number;
  appPath?: string;
  executable?: string;
  args?: string[];
  displayId?: string;
  headless?: boolean;
  viewport?: ViewportConfig;
}

export interface I18nCurrency {
  amount: number;
  code: string;
}

export type I18nDateStyle = 'short' | 'medium' | 'long' | 'full';

export interface VisualClip {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Step =
  | { kind: 'goto'; url: string }
  | { kind: 'launch'; target: string }
  | { kind: 'click'; selector: string }
  | { kind: 'fill'; selector: string; value: string; secret?: boolean }
  | { kind: 'select'; selector: string; value: string; secret?: boolean }
  | { kind: 'upload'; selector: string; files: string[] }
  | { kind: 'download'; selector: string }
  | { kind: 'drag'; from: string; to: string }
  | { kind: 'press'; key: string }
  | { kind: 'expectText'; text: string }
  | { kind: 'expectNotText'; text: string }
  | { kind: 'expectVisible'; selector: string }
  | { kind: 'expectHidden'; selector: string }
  | { kind: 'wait'; ms: number }
  | {
      kind: 'request';
      method: string;
      url: string;
      headers?: Record<string, string>;
      body?: string;
      json?: unknown;
      save?: string;
      expectStatus?: number | number[];
      expectBody?: string;
      expectJson?: unknown;
      timeoutMs?: number;
    }
  | {
      kind: 'mock';
      url: string;
      method?: string;
      status?: number;
      body?: string;
      json?: unknown;
      headers?: Record<string, string>;
      delayMs?: number;
      abort?: boolean;
    }
  | { kind: 'unmock'; url?: string }
  | {
      kind: 'i18n';
      locale?: string;
      untranslated?: boolean;
      date?: string;
      dateStyle?: I18nDateStyle;
      number?: number;
      currency?: I18nCurrency;
      ignore?: string[];
      /** Check that the page shows pseudo-localized text. */
      pseudo?: boolean;
      /** Expected page text direction. Default: rtl for RTL locales, else ltr. */
      direction?: 'ltr' | 'rtl';
    }
  | {
      kind: 'network';
      /** Preset name such as "4g" or "airplane", when the step used one. */
      preset?: import('./network.js').NetworkPreset;
      offline?: boolean;
      latencyMs?: number;
      downloadKbps?: number;
      uploadKbps?: number;
    }
  | { kind: 'a11y'; rules?: string[]; ignore?: string[]; wcag?: 'a' | 'aa'; exclude?: string[] }
  | {
      kind: 'performance';
      maxLoadMs?: number;
      maxDomContentLoadedMs?: number;
      maxDurationMs?: number;
      maxRequests?: number;
      maxTransferBytes?: number;
    }
  | { kind: 'use'; module: string; vars?: Record<string, string>; secretVars?: string[] }
  | { kind: 'email'; name: string; to?: string; from?: string; subject?: string; regex?: string; timeoutMs?: number; secret?: boolean }
  | { kind: 'sms'; name: string; from?: string; regex?: string; timeoutMs?: number; secret?: boolean }
  | { kind: 'act'; prompt: string }
  | { kind: 'tap'; prompt: string }
  | { kind: 'input'; prompt: string; value: string; secret?: boolean }
  | { kind: 'assert'; prompt: string }
  | { kind: 'query'; prompt: string; name: string; secret?: boolean }
  | { kind: 'visual'; name: string; threshold?: number; mask?: string[]; clip?: VisualClip };

export interface TestSpec {
  name: string;
  platform: Platform;
  /** Optional engine override. "maestro" runs the test with the Maestro CLI on Android or iOS. */
  engine?: Engine;
  target: TargetConfig;
  steps: Step[];
  timeoutMs?: number;
  cache?: boolean;
  /** Secret values collected from steps and module vars (hidden in all output). */
  secrets?: string[];
  file: string;
  dir: string;
  /** Tags for filtering, for example tags: [smoke, checkout]. */
  tags?: string[];
  /** Browser for web tests. Default chromium. */
  browser?: BrowserName;
  /** Browser language or expected locale for Electron and mobile i18n checks. */
  locale?: string;
  /** Browser time zone for web tests, for example "Europe/Berlin". */
  timezone?: string;
  /** Values for {{name}} templates. */
  vars?: Record<string, string>;
  /** Data-driven cases: each case is a set of variable values. */
  cases?: Array<Record<string, string>>;
  /** Label for the active data-driven case. */
  caseLabel?: string;
  /** Setup steps that run before the test steps. */
  before?: Step[];
  /** Cleanup steps that always run after the test steps. */
  after?: Step[];
}

export interface HealInfo {
  from: string;
  to: string;
  reason?: string;
}

/** A compact view of a web page for AI planning and test generation. */
export interface AppSnapshot {
  title: string;
  url: string;
  text: string;
  elements: Array<{ selector: string; role: string; name: string }>;
}

export type StepStatus = 'passed' | 'failed' | 'skipped';

export interface StepResult {
  index: number;
  step: Step;
  title: string;
  /** Set when this step comes from a before/setup or after/cleanup hook. */
  hook?: 'before' | 'after';
  status: StepStatus;
  ms: number;
  detail?: string;
  cached?: boolean;
  healed?: HealInfo;
  error?: string;
  /** Path relative to the run folder, for example "artifacts/step-03.png". */
  screenshot?: string;
  /** Path relative to the run folder for a visual diff image, for example "artifacts/step-02-diff.png". */
  diff?: string;
  /** Current screenshot for a visual mismatch, waiting for approval. */
  actual?: string;
  /** Page URL when the step failed (web and Electron). */
  pageUrl?: string;
  /** Visible page text when the step failed (truncated). */
  pageText?: string;
}

/** Why a test failed, with evidence and suggested next steps. */
export interface Diagnosis {
  summary: string;
  cause: 'product' | 'test' | 'environment' | 'unknown';
  evidence: string[];
  suggestions: string[];
  /** True when an AI model wrote or refined the diagnosis. */
  ai?: boolean;
  model?: string;
  generatedAt: string;
}

/** One AI model call or AI step, used for usage tracking. */
export interface AiUsageEntry {
  kind: string;
  model?: string;
  durationMs: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface AiUsage {
  calls: number;
  durationMs: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  estimatedCostUsd: number;
  models?: string[];
}

export interface RunResult {
  id: string;
  name: string;
  platform: Platform;
  file: string;
  status: StepStatus;
  dryRun: boolean;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  steps: StepResult[];
  artifactsDir: string;
  /** Path relative to the run folder, for example "artifacts/video.webm". */
  video?: string;
  /** Path relative to the run folder for a Playwright trace, for example "artifacts/trace.zip". */
  trace?: string;
  error?: string;
  queries?: Record<string, unknown>;
  /** Browser used for a web run. */
  browser?: BrowserName;
  /** Viewport used for a web run. */
  viewport?: ViewportConfig;
  /** Locale used for web, Electron or mobile i18n checks. */
  locale?: string;
  /** Time zone used for a web run. */
  timezone?: string;
  tags?: string[];
  /** Environment profile name, when one was used. */
  profile?: string;
  /** Data-driven case label, when cases were used. */
  caseLabel?: string;
  logs?: string[];
  diagnosis?: Diagnosis;
  aiUsage?: AiUsage;
  /** SHA-256 of the effective test spec, browser, viewport and profile used for this run. */
  specHash?: string;
}
