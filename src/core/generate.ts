import fs from 'node:fs';
import path from 'node:path';
import { resolveTargetUrl } from '../drivers/util.js';
import { stringify } from 'yaml';
import { PageDriver } from '../drivers/page.js';
import { chatJson, resolveAiConfig } from './ai.js';
import { knowledgeSection } from './knowledge.js';
import { memorySection } from './memory.js';
import { isHttpUrl, isInside } from './security.js';
import { assertYamlOutput, defaultTestsDir, parseSpec, parseStep, slugify, stepsForPlatform, stepToYaml } from './spec.js';
import type { AppSnapshot, Step } from './types.js';

export interface GenerateOptions {
  url: string;
  brief?: string;
  name?: string;
  out?: string;
  headed?: boolean;
  cwd?: string;
  testsDir?: string;
  /** When set, "out" must be a .yaml file inside this folder. */
  confineOutTo?: string;
}

export interface GenerateResult {
  file: string;
  name: string;
  steps: Step[];
  model: string;
}

function targetUrl(url: string, cwd: string): string {
  if (isHttpUrl(url)) return url.trim();
  // Relative paths resolve from the project folder; other schemes (file:, javascript:, data:) are rejected.
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) {
    return resolveTargetUrl(url, cwd)!;
  }
  throw new Error('The URL must start with http:// or https://.');
}

/**
 * Generate a YAML web test from a URL and a plain-English brief.
 * Opens the page, reads its interactive elements, and asks the model for steps.
 */
export async function generateTest(opts: GenerateOptions): Promise<GenerateResult> {
  const cwd = opts.cwd ?? process.cwd();
  if (!opts.url || !opts.url.trim()) {
    throw new Error('Usage: ruvi generate <url> --brief "what to test" [--out tests/name.yaml]');
  }
  const brief = (opts.brief ?? '').trim();
  if (opts.out) {
    // Refuse to replace an existing test before opening a browser or calling a model.
    assertYamlOutput(opts.out);
    const earlyOut = path.resolve(cwd, opts.out);
    if (opts.confineOutTo && !isInside(opts.confineOutTo, earlyOut)) {
      throw new Error('The output file must be a .yaml file inside the tests folder.');
    }
    if (fs.existsSync(earlyOut)) {
      throw new Error(`File already exists: ${path.relative(cwd, earlyOut) || earlyOut}. Choose another --out name or delete the old file first.`);
    }
  }
  const cfg = await resolveAiConfig();
  if (!cfg) {
    throw new Error(
      'generate needs a vision model. Start Ollama and run "ollama pull qwen3-vl:8b-instruct" (then "ruvi local --write"), or set MIDSCENE_MODEL_* in .env.',
    );
  }

  const pageUrl = targetUrl(opts.url, cwd);
  const driver = new PageDriver('web');
  const tmpDir = path.join(cwd, '.ruvi', 'tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  let snapshot: AppSnapshot | undefined;
  let screenshot: Buffer | undefined;
  try {
    await driver.init(
      { url: pageUrl },
      cwd,
      { runDir: tmpDir, artifactsDir: tmpDir, timeoutMs: 25_000, headed: !!opts.headed, onLog: () => {} },
    );
    snapshot = await driver.snapshot();
    screenshot = await driver.screenshot().catch(() => undefined);
  } finally {
    await driver.close().catch(() => {});
  }
  if (!snapshot) throw new Error('Could not read the page to generate a test.');

  const prompt = `Write a RUVI YAML test for this web page.
${brief ? `Test goal: ${brief}` : 'Test goal: a smoke test of the main user flow.'}${knowledgeSection(cwd)}${memorySection(cwd)}
Page title: ${snapshot.title}
Page URL: ${snapshot.url}

Visible text (truncated):
${snapshot.text.slice(0, 3000)}

Interactive elements (selector | role | name):
${snapshot.elements.slice(0, 100).map((e) => `${e.selector} | ${e.role} | ${e.name}`).join('\n')}

Rules:
- Use 3 to 12 steps. Start from this page (do not add goto unless the goal needs another URL).
- Prefer selectors from the list above. Use deterministic steps when a selector exists: click, fill, press, expectVisible, expectHidden, expectText, expectNotText, wait.
- Use plain-English steps (act, assert, query) only when the goal needs judgment.
- End with at least one expect* or assert step.
- Step shapes: {"click":"selector"}, {"fill":{"selector":"...","value":"..."}}, {"press":"Enter"}, {"expectText":"..."}, {"expectNotText":"..."}, {"expectVisible":"selector"}, {"expectHidden":"selector"}, {"wait":500}, {"act":"plain English goal"}, {"assert":"plain English check"}, {"query":{"prompt":"what to read","name":"result"}}.
- Use only page text and element names you can see above for typed values, unless the goal gives them.
Reply as JSON: {"name":"short test name","steps":[...]}`;

  const raw = await chatJson<{ name?: unknown; steps?: unknown }>(cfg, [
    { role: 'system', content: 'You write reliable UI tests as JSON. Reply with JSON only.' },
    {
      role: 'user',
      content: prompt,
      images: screenshot ? [screenshot] : undefined,
    },
  ]);

  const rawSteps = Array.isArray(raw?.steps) ? raw.steps : [];
  const allowed = new Set(stepsForPlatform('web'));
  const steps: Step[] = [];
  for (let i = 0; i < rawSteps.length; i++) {
    try {
      const step = parseStep(rawSteps[i], i);
      if (!allowed.has(step.kind)) throw new Error(`The "${step.kind}" step is not supported for web generation.`);
      steps.push(step);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`The AI model returned an invalid step ${i + 1} (${reason}). Try again or make the brief more specific.`);
    }
  }
  if (steps.length === 0) {
    throw new Error('The AI model did not return any valid steps. Try again or make the brief more specific.');
  }
  const last = steps[steps.length - 1];
  if (last.kind !== 'assert' && !last.kind.startsWith('expect')) {
    throw new Error('The AI model did not return a final check step (expect* or assert). Try again or make the brief more specific.');
  }

  const name =
    (opts.name ?? '').trim() ||
    (typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : '') ||
    `Generated: ${brief || snapshot.title || opts.url}`;
  // Keep the resolved URL so the test works from any folder (relative paths resolve from the YAML file).
  const target = { url: pageUrl };
  const yamlText = stringify({ name, platform: 'web', target, steps: steps.map(stepToYaml) });

  let outFile: string;
  if (opts.out) {
    outFile = path.resolve(cwd, opts.out);
  } else {
    const dir = opts.testsDir ? path.resolve(cwd, opts.testsDir) : defaultTestsDir(cwd);
    fs.mkdirSync(dir, { recursive: true });
    const base = slugify(name);
    outFile = path.join(dir, `${base}.yaml`);
    let n = 2;
    while (fs.existsSync(outFile)) {
      outFile = path.join(dir, `${base}-${n}.yaml`);
      n++;
    }
  }

  if (fs.existsSync(outFile)) {
    throw new Error(`File already exists: ${path.relative(cwd, outFile) || outFile}. Choose another --out name or delete the old file first.`);
  }
  // Validate before writing.
  parseSpec(yamlText, outFile);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, yamlText, { flag: 'wx' });

  return { file: path.relative(cwd, outFile) || outFile, name, steps, model: cfg.model };
}
