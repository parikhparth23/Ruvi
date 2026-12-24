import { AsyncLocalStorage } from 'node:async_hooks';
import type { AiUsage, AiUsageEntry } from './types.js';

/**
 * Model layer for RUVI.
 *
 * RUVI can use any OpenAI-compatible vision model:
 * - a local Ollama server (auto-detected on http://127.0.0.1:11434), or
 * - a cloud API (set MIDSCENE_MODEL_* in .env or the environment).
 *
 * The same settings drive our own agent calls (explore, generate, heal) and
 * Midscene's vision steps (act, tap, input, assert, query).
 */

export interface UsageCollector {
  entries: Array<AiUsageEntry & { costUsd: number }>;
}

const usageStorage = new AsyncLocalStorage<UsageCollector>();

export function createAiUsageSession(): UsageCollector {
  return { entries: [] };
}

export function runWithAiUsage<T>(session: UsageCollector, fn: () => Promise<T>): Promise<T> {
  return usageStorage.run(session, fn);
}

function modelRates(model: string): { input: number; output: number } {
  const envIn = Number(process.env.RUVI_AI_PRICE_INPUT_PER_1M);
  const envOut = Number(process.env.RUVI_AI_PRICE_OUTPUT_PER_1M);
  // Dollars per 1M tokens. Users can override with RUVI_AI_PRICE_* env vars.
  const defaults: Array<[RegExp, number, number]> = [
    [/gpt-4o-mini/i, 0.15, 0.6],
    [/gpt-4o/i, 2.5, 10],
    [/gpt-4\.1-mini/i, 0.4, 1.6],
    [/gpt-4\.1/i, 2, 8],
    [/o4-mini/i, 1.1, 4.4],
    [/\bo3/i, 2, 8],
    [/claude.*haiku/i, 0.8, 4],
    [/claude.*sonnet/i, 3, 15],
  ];
  const hit = defaults.find(([re]) => re.test(model));
  const input = Number.isFinite(envIn) && envIn >= 0 ? envIn : hit ? hit[1] : 0;
  const output = Number.isFinite(envOut) && envOut >= 0 ? envOut : hit ? hit[2] : 0;
  return { input, output };
}

/** Record one AI call or AI step toward the current run's usage. */
export function recordAiCall(entry: AiUsageEntry, opts: { costUsd?: number } = {}): void {
  const session = usageStorage.getStore();
  if (!session) return;
  session.entries.push({ ...entry, costUsd: opts.costUsd ?? 0 });
}

export function summarizeAiUsage(session: UsageCollector): AiUsage {
  const usage: AiUsage = { calls: session.entries.length, durationMs: 0, estimatedCostUsd: 0 };
  const models = new Set<string>();
  let prompt: number | undefined;
  let completion: number | undefined;
  let total: number | undefined;
  for (const e of session.entries) {
    usage.durationMs += Math.max(0, Math.round(e.durationMs));
    usage.estimatedCostUsd += e.costUsd;
    if (e.model) models.add(e.model);
    if (e.promptTokens !== undefined) prompt = (prompt ?? 0) + e.promptTokens;
    if (e.completionTokens !== undefined) completion = (completion ?? 0) + e.completionTokens;
    if (e.totalTokens !== undefined) total = (total ?? 0) + e.totalTokens;
  }
  if (prompt !== undefined) usage.promptTokens = prompt;
  if (completion !== undefined) usage.completionTokens = completion;
  if (total !== undefined) usage.totalTokens = total;
  if (models.size > 0) usage.models = [...models];
  usage.estimatedCostUsd = Math.round(usage.estimatedCostUsd * 1_000_000) / 1_000_000;
  return usage;
}

export interface AiConfig {
  provider: 'ollama' | 'openai';
  /** OpenAI-compatible base URL, for example http://127.0.0.1:11434/v1 */
  baseUrl: string;
  apiKey: string;
  model: string;
  family?: string;
  source: 'env' | 'ollama-auto' | 'ollama-env';
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  /** PNG/JPEG image buffers to attach to this message. */
  images?: Buffer[];
}

export interface ChatOptions {
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}

const DEFAULT_OLLAMA = 'http://127.0.0.1:11434';
const VISION_HINT = /(vl|vision|llava|moondream|gemma3|minicpm|pixtral|internvl|ui-?tars)/i;

export function ollamaBase(): string {
  const host = (process.env.OLLAMA_HOST || DEFAULT_OLLAMA).trim();
  const url = /^https?:\/\//i.test(host) ? host : `http://${host}`;
  return url.replace(/\/+$/, '');
}

/** List model names from a running Ollama server. Returns undefined when it is not reachable. */
export async function fetchOllamaModels(base = ollamaBase(), timeoutMs = 1500): Promise<string[] | undefined> {
  try {
    const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
    return (data.models ?? []).map((m) => m.name ?? m.model ?? '').filter(Boolean);
  } catch {
    return undefined;
  }
}

/** Model families that Midscene 1.21.0 accepts. */
const MIDSCENE_FAMILIES = new Set([
  'jev', 'ant-ling', 'step', 'doubao-vision', 'doubao-seed', 'gemini', 'qwen2.5-vl', 'qwen3-vl',
  'qwen3', 'qwen3.5', 'qwen3.6', 'qwen4', 'vlm-ui-tars', 'vlm-ui-tars-doubao', 'vlm-ui-tars-doubao-1.5',
  'glm-v', 'auto-glm', 'auto-glm-multilingual', 'gpt-5', 'gpt-6', 'deepseek', 'tencent-hy', 'kimi',
  'kimi3', 'muse-ember', 'xiaomi-mimo',
]);

/** Turn a family name into one Midscene accepts. The old "openai" name maps to gpt-5. */
export function normalizeFamily(family: string | undefined): string | undefined {
  const f = (family ?? '').trim().toLowerCase();
  if (!f) return undefined;
  if (f === 'openai' || /^gpt-4/.test(f) || f === 'gpt') return 'gpt-5';
  return MIDSCENE_FAMILIES.has(f) ? f : undefined;
}

/** Midscene model family for a local model name. */
export function familyForModel(model: string): string | undefined {
  const m = model.toLowerCase();
  if (/qwen3[-_.]?vl/.test(m)) return 'qwen3-vl';
  if (/qwen2[._-]?5[-_.]?vl/.test(m)) return 'qwen2.5-vl';
  if (/ui-?tars/.test(m)) return 'vlm-ui-tars';
  if (/doubao/.test(m)) return 'doubao-vision';
  if (/gemini/.test(m)) return 'gemini';
  return undefined;
}

/** Turn a provider URL into an OpenAI-compatible base URL (adds /v1 when the URL has no path). */
export function normalizeBaseUrl(raw: string): string {
  let u = raw.trim().replace(/\/+$/, '');
  u = u.replace(/\/api$/i, '');
  if (/^https?:\/\/[^/]+$/i.test(u)) u += '/v1';
  return u;
}

function isLocalUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0|host\.docker\.internal)(:|\/|$)/i.test(url);
}

/** True when Ollama reports vision support for the model (falls back to the name hint). */
async function ollamaModelIsVision(base: string, model: string): Promise<boolean> {
  try {
    const res = await fetch(`${base}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(1500),
    });
    if (res.ok) {
      const data = (await res.json()) as { capabilities?: unknown };
      if (Array.isArray(data.capabilities)) {
        return data.capabilities.map((c) => String(c).toLowerCase()).includes('vision');
      }
    }
  } catch {
    // fall back to the name hint
  }
  return VISION_HINT.test(model) || /qwen3[-_.]?vl/i.test(model);
}

/** Pick a vision model from a running Ollama server. Returns undefined when none is usable. */
export async function detectOllamaModel(): Promise<{ baseUrl: string; model: string; family?: string } | undefined> {
  const base = ollamaBase();
  const models = await fetchOllamaModels(base);
  if (!models || models.length === 0) return undefined;
  const wanted = (process.env.RUVI_OLLAMA_MODEL || '').trim();
  let model: string | undefined;
  if (wanted) {
    if (!(await ollamaModelIsVision(base, wanted))) return undefined;
    model = wanted;
  } else {
    // Plain Qwen3-VL tags on Ollama are thinking builds. Prefer an "-instruct" tag when one is installed.
    const qwen3 = models.filter((m) => /qwen3[-_.]?vl/i.test(m));
    const named = [
      ...qwen3.filter((m) => /instruct/i.test(m)),
      ...qwen3.filter((m) => !/instruct/i.test(m)),
      ...models.filter((m) => /ui-?tars/i.test(m)),
      ...models.filter((m) => VISION_HINT.test(m) && !qwen3.includes(m) && !/ui-?tars/i.test(m)),
    ];
    for (const m of named) {
      if (await ollamaModelIsVision(base, m)) {
        model = m;
        break;
      }
    }
    if (!model) {
      for (const m of models) {
        if (await ollamaModelIsVision(base, m)) {
          model = m;
          break;
        }
      }
    }
    // A text-only model cannot run vision steps: do not auto-configure it.
    if (!model) return undefined;
  }
  return { baseUrl: `${base}/v1`, model, family: familyForModel(model) };
}

/** Resolve the model settings. Returns undefined when no model is configured and no Ollama server runs. */
export async function resolveAiConfig(opts: { autoLocal?: boolean } = {}): Promise<AiConfig | undefined> {
  const envModel = (process.env.MIDSCENE_MODEL_NAME || '').trim();
  const envKey = (process.env.MIDSCENE_MODEL_API_KEY || '').trim();
  const envBase = (process.env.MIDSCENE_MODEL_BASE_URL || '').trim();
  const envFamily = (process.env.MIDSCENE_MODEL_FAMILY || '').trim();

  if (envModel) {
    let base = envBase;
    let source: AiConfig['source'] = 'env';
    if (!base) {
      const local = await detectOllamaModel();
      if (local) {
        base = local.baseUrl;
        source = 'ollama-auto';
      }
    }
    if (!base) return undefined;
    const local = isLocalUrl(base);
    const apiKey = envKey || (local ? 'ollama' : '');
    if (!apiKey) return undefined;
    const family = normalizeFamily(envFamily) || (local ? familyForModel(envModel) : undefined);
    return {
      provider: local ? 'ollama' : 'openai',
      baseUrl: normalizeBaseUrl(base),
      apiKey,
      model: envModel,
      family,
      source: local ? 'ollama-env' : source === 'ollama-auto' ? 'ollama-auto' : 'env',
    };
  }

  if (opts.autoLocal === false) return undefined;
  const local = await detectOllamaModel();
  if (!local) return undefined;
  return {
    provider: 'ollama',
    baseUrl: normalizeBaseUrl(local.baseUrl),
    apiKey: 'ollama',
    model: local.model,
    family: local.family,
    source: 'ollama-auto',
  };
}

/**
 * Make sure the Midscene environment variables point to a usable model.
 * Fills in Ollama settings when a local server is running.
 */
export async function ensureMidsceneEnv(): Promise<AiConfig> {
  const cfg = await resolveAiConfig();
  if (!cfg) {
    const models = await fetchOllamaModels();
    const localHint =
      models && models.length > 0
        ? `Ollama is running at ${ollamaBase()}, but its models (${models.join(', ')}) did not resolve to a vision model. Run "ollama pull qwen3-vl:8b-instruct" or set RUVI_OLLAMA_MODEL.`
        : `No local Ollama server answered at ${ollamaBase()}. Install it from https://ollama.com/download, then run "ollama pull qwen3-vl:8b-instruct" and "ruvi local --write".`;
    throw new Error(
      `No AI model is configured. Set MIDSCENE_MODEL_NAME, MIDSCENE_MODEL_API_KEY and MIDSCENE_MODEL_BASE_URL in .env (any OpenAI-compatible vision model), or use local Ollama. ${localHint}`,
    );
  }
  process.env.MIDSCENE_MODEL_NAME = cfg.model;
  process.env.MIDSCENE_MODEL_BASE_URL = cfg.baseUrl;
  process.env.MIDSCENE_MODEL_API_KEY = cfg.apiKey;
  const rawFamily = (process.env.MIDSCENE_MODEL_FAMILY || '').trim();
  const normFamily = normalizeFamily(rawFamily);
  if (normFamily) process.env.MIDSCENE_MODEL_FAMILY = normFamily;
  else if (rawFamily) delete process.env.MIDSCENE_MODEL_FAMILY;
  if (!process.env.MIDSCENE_MODEL_FAMILY && cfg.family) process.env.MIDSCENE_MODEL_FAMILY = cfg.family;
  return cfg;
}

export interface AiStatus {
  configured: boolean;
  source?: AiConfig['source'];
  provider?: AiConfig['provider'];
  model?: string;
  baseUrl?: string;
  family?: string;
  ollama: {
    baseUrl: string;
    running: boolean;
    models: string[];
    recommended: string;
  };
  hint: string;
}

/** Status for doctor and the dashboard. Never throws. */
export async function aiStatus(): Promise<AiStatus> {
  const base = ollamaBase();
  const models = await fetchOllamaModels(base);
  const cfg = await resolveAiConfig();
  const ollama = {
    baseUrl: base,
    running: models !== undefined,
    models: models ?? [],
    recommended: 'qwen3-vl:8b-instruct',
  };
  if (!cfg) {
    return {
      configured: false,
      ollama,
      hint: ollama.running
        ? 'Ollama is running. Pull a vision model with "ollama pull qwen3-vl:8b-instruct", then run "ruvi local --write".'
        : 'Start Ollama and pull a vision model, or set MIDSCENE_MODEL_* for a cloud model. See "ruvi local".',
    };
  }
  return {
    configured: true,
    source: cfg.source,
    provider: cfg.provider,
    model: cfg.model,
    baseUrl: cfg.baseUrl,
    family: cfg.family,
    ollama,
    hint: cfg.provider === 'ollama' ? 'Using a local Ollama model.' : 'Using an OpenAI-compatible model API.',
  };
}

function contentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text: unknown }).text ?? '') : ''))
      .join('');
  }
  return '';
}

/** Send one chat request to the configured OpenAI-compatible endpoint. Returns the text reply. */
export async function chatText(cfg: AiConfig, messages: ChatMessage[], opts: ChatOptions = {}): Promise<string> {
  let maxTokens = opts.maxTokens ?? 1400;
  for (let attempt = 0; ; attempt++) {
    const callStarted = Date.now();
    const body: Record<string, unknown> = {
      model: cfg.model,
      stream: false,
      temperature: opts.temperature ?? 0.2,
      max_tokens: maxTokens,
      messages: messages.map((m) => {
        if (m.images && m.images.length > 0) {
          return {
            role: m.role,
            content: [
              { type: 'text', text: m.content },
              ...m.images.map((img) => ({
                type: 'image_url',
                image_url: { url: `data:image/png;base64,${img.toString('base64')}` },
              })),
            ],
          };
        }
        return { role: m.role, content: m.content };
      }),
    };

    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? (cfg.provider === 'ollama' ? 240_000 : 120_000)),
    }).catch((err) => {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Cannot reach the AI model at ${cfg.baseUrl} (model "${cfg.model}"): ${reason}. For local Ollama, check that "ollama serve" runs and the model is pulled.`,
      );
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(
        `The AI model at ${cfg.baseUrl} returned HTTP ${res.status} for model "${cfg.model}": ${text.slice(0, 400)}`,
      );
    }

    const data = (await res.json()) as {
      choices?: Array<{
        message?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown };
        finish_reason?: string;
      }>;
      error?: { message?: string } | string;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    if (data.error) {
      const msg = typeof data.error === 'string' ? data.error : data.error.message ?? JSON.stringify(data.error);
      throw new Error(`The AI model returned an error: ${msg}`);
    }
    const usage = data.usage ?? {};
    const promptTokens = typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : undefined;
    const completionTokens = typeof usage.completion_tokens === 'number' ? usage.completion_tokens : undefined;
    const totalTokens = typeof usage.total_tokens === 'number' ? usage.total_tokens : undefined;
    const rates = modelRates(cfg.model);
    const costUsd =
      cfg.provider === 'ollama'
        ? 0
        : ((promptTokens ?? 0) * rates.input + (completionTokens ?? 0) * rates.output) / 1_000_000;
    recordAiCall(
      {
        kind: 'chat',
        model: cfg.model,
        durationMs: Date.now() - callStarted,
        promptTokens,
        completionTokens,
        totalTokens,
      },
      { costUsd },
    );
    const choice = data.choices?.[0];
    const message = choice?.message;
    const content = contentToText(message?.content).trim();
    if (content) return content;
    // Thinking models (for example the plain "qwen3-vl:8b" Ollama tag) put their text in
    // "reasoning". If the token budget ran out during thinking, retry once with more room.
    const reasoning =
      contentToText(message?.reasoning_content).trim() || contentToText(message?.reasoning).trim();
    if (!reasoning) throw new Error('The AI model returned an empty reply.');
    if (choice?.finish_reason === 'length' && attempt < 3 && maxTokens < 4096) {
      maxTokens = Math.min(4096, maxTokens * 2);
      continue;
    }
    return reasoning;
  }
}

/** Pull the first JSON value out of a model reply (handles code fences and prose around it). */
export function extractJson(text: string): unknown | undefined {
  if (!text) return undefined;
  const cleaned = text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```(?:json|JSON)?/g, '')
    .trim();
  const candidates = [cleaned.indexOf('{'), cleaned.indexOf('[')].filter((i) => i >= 0);
  if (candidates.length === 0) return undefined;
  const start = Math.min(...candidates);
  const open = cleaned[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(cleaned.slice(start, i + 1));
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}

/**
 * Ask the model for JSON and parse it. Retries with a correction message when the reply is not valid JSON.
 */
export async function chatJson<T>(cfg: AiConfig, messages: ChatMessage[], opts: ChatOptions & { retries?: number } = {}): Promise<T> {
  const retries = opts.retries ?? 2;
  const history: ChatMessage[] = [
    ...messages,
    { role: 'system', content: 'Reply with one valid JSON value only. No prose, no code fences.' },
  ];
  let lastText = '';
  for (let attempt = 0; attempt <= retries; attempt++) {
    lastText = await chatText(cfg, history, opts);
    const parsed = extractJson(lastText);
    if (parsed !== undefined) return parsed as T;
    history.push({ role: 'assistant', content: lastText });
    history.push({
      role: 'user',
      content: 'That was not valid JSON. Reply again with only the JSON value, without markdown fences.',
    });
  }
  throw new Error(`The AI model did not return valid JSON. Last reply started with: ${lastText.slice(0, 200)}`);
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
