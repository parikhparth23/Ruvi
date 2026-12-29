import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { affectedTests, compareFiles, testCandidates, type AffectedResult, type AffectedTest } from './affected.js';
import { chatJson, resolveAiConfig } from './ai.js';
import { errorMessage } from '../drivers/util.js';
import { knowledgeSection } from './knowledge.js';
import { memorySection } from './memory.js';
import { describeStep, loadSpec } from './spec.js';

export interface AiAffectedResult extends AffectedResult {
  ai: { used: boolean; model?: string; note?: string };
}

interface TestSummary {
  file: string;
  name: string;
  platform: string;
  target: string;
  steps: string[];
}

function norm(p: string): string {
  return p.split(path.sep).join('/').replace(/^\.\//, '');
}

function summarizeTests(files: string[], cwd: string): TestSummary[] {
  const out: TestSummary[] = [];
  for (const file of files) {
    try {
      const spec = loadSpec(file, undefined, cwd);
      out.push({
        file: norm(path.relative(cwd, file)),
        name: spec.name,
        platform: spec.platform,
        target: JSON.stringify(spec.target),
        steps: spec.steps.map(describeStep).slice(0, 25),
      });
    } catch {
      // skip invalid tests here; affectedTests already reports them
    }
  }
  return out;
}

function diffText(baseRef: string, changedFiles: string[], cwd: string): string {
  let text = '';
  try {
    const res = spawnSync('git', ['-C', cwd, 'diff', '--unified=2', '--end-of-options', baseRef, '--'], {
      encoding: 'utf8',
      timeout: 15_000,
      maxBuffer: 4_000_000,
    });
    text = res.stdout ?? '';
  } catch {
    text = '';
  }
  let out = text.slice(0, 6000);
  // New (untracked) files are not in git diff; add a short preview of each.
  for (const f of changedFiles) {
    if (out.includes(`b/${f}`) || out.includes(`+++ b/${f}`)) continue;
    try {
      const abs = path.resolve(cwd, f);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
      const size = fs.statSync(abs).size;
      if (size > 200_000) continue;
      out += `\n--- changed file: ${f} ---\n${fs.readFileSync(abs, 'utf8').slice(0, 1500)}\n`;
    } catch {
      // binary or unreadable file; the name is still in the changed list
    }
  }
  return out.slice(0, 9000);
}

/**
 * Pick tests for a code change with the AI model (understanding the diff),
 * instead of only matching file names. Falls back to file matching when no
 * model is configured or the model call fails.
 */
export async function affectedTestsWithAi(baseRef: string, inputs: string | readonly string[], cwd = process.cwd()): Promise<AiAffectedResult> {
  const files = testCandidates(inputs, cwd);
  const base = affectedTests(baseRef, files, cwd);
  const cfg = await resolveAiConfig();
  if (!cfg) {
    return {
      ...base,
      ai: { used: false, note: 'No AI model is configured, so file matching was used. Start Ollama (or set MIDSCENE_MODEL_*) to let the model pick tests.' },
    };
  }
  const tests = summarizeTests(files, cwd);
  if (tests.length === 0) {
    return { ...base, tests: [], ai: { used: true, model: cfg.model, note: 'No valid tests found to choose from.' } };
  }

  const testList = tests
    .map((t) => `- ${t.file} | ${t.platform} | "${t.name}" | target ${t.target.slice(0, 120)}\n  steps: ${t.steps.join(' ; ').slice(0, 400)}`)
    .join('\n');
  const diff = diffText(baseRef, base.changedFiles, cwd);
  const prompt = `A code change was made. Choose the UI tests that should run to check this change.
Think about what the change does: which pages, flows, components, or behavior it touches. Pick every test that the change can break or that should verify it. Do not pick unrelated tests just because they share a folder.${knowledgeSection(cwd)}${memorySection(cwd)}

Changed files (${base.changedFiles.length}):
${base.changedFiles.slice(0, 80).join('\n') || '(none)'}

Diff (truncated):
${diff || '(no text diff available)'}

Available tests (file | platform | name | target):
${testList.slice(0, 8000)}

Reply as JSON: {"selected":[{"file":"<one of the test files above>","reason":"<short reason tied to the change>"}]}
If no test is related to the change, reply {"selected":[]}.`;

  try {
    const res = await chatJson<unknown>(cfg, [
      { role: 'system', content: 'You select UI regression tests for a code change and reply with JSON only.' },
      { role: 'user', content: prompt },
    ]);
    const hasSelectedList =
      Array.isArray(res) ||
      (!!res && typeof res === 'object' && Array.isArray((res as { selected?: unknown }).selected));
    if (!hasSelectedList) {
      // A malformed reply must not drop tests: fall back to file matching.
      return {
        ...base,
        ai: { used: false, model: cfg.model, note: 'The AI model reply had no usable "selected" list, so file matching was used.' },
      };
    }
    const rawPicks = Array.isArray(res) ? res : ((res as { selected: unknown[] }).selected);
    const byFile = new Map(tests.map((t) => [t.file, t]));
    // Start with every file-matched test: an AI subset must never drop them.
    const picked: AffectedTest[] = base.tests.map((t) => ({ ...t, reasons: [...t.reasons] }));
    const byPickedFile = new Map(picked.map((t) => [t.file, t]));
    for (const raw of rawPicks) {
      if (!raw || typeof raw !== 'object') continue;
      const p = raw as { file?: unknown; reason?: unknown };
      const wanted = typeof p.file === 'string' ? norm(p.file.trim()) : '';
      if (!wanted) continue;
      const keys = [...byFile.keys()];
      let key: string | undefined = byFile.has(wanted) ? wanted : keys.find((k) => k.endsWith(wanted) || wanted.endsWith(k));
      if (!key) {
        const baseName = path.posix.basename(wanted);
        key = keys.find((k) => path.posix.basename(k) === baseName);
      }
      if (!key) continue;
      const t = byFile.get(key)!;
      const reason = typeof p.reason === 'string' && p.reason.trim() ? p.reason.trim().slice(0, 240) : 'related to the change';
      const aiReason = `AI (${cfg.model}): ${reason}`;
      const existing = byPickedFile.get(t.file);
      if (existing) {
        if (!existing.reasons.includes(aiReason)) existing.reasons.push(aiReason);
        existing.score = Math.max(existing.score, 100);
        continue;
      }
      const entry: AffectedTest = { file: t.file, name: t.name, platform: t.platform, reasons: [aiReason], score: 100 };
      picked.push(entry);
      byPickedFile.set(entry.file, entry);
    }
    picked.sort((a, b) => b.score - a.score || compareFiles(a.file, b.file));
    return { ...base, tests: picked, ai: { used: true, model: cfg.model } };
  } catch (err) {
    return {
      ...base,
      ai: { used: false, model: cfg.model, note: `The AI model call failed, so file matching was used: ${errorMessage(err).slice(0, 200)}` },
    };
  }
}
