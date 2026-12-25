import { chatText, resolveAiConfig } from './ai.js';
import { memorySection } from './memory.js';

/**
 * Ask the configured AI model to describe a visual mismatch in plain words.
 * Returns undefined when no model is configured or the call fails; a note must
 * never change the result of a visual step.
 */
export async function describeVisualChange(
  baseline: Buffer,
  current: Buffer,
  opts: { name?: string; detail?: string; cwd?: string } = {},
): Promise<string | undefined> {
  const cfg = await resolveAiConfig();
  if (!cfg) return undefined;
  const memory = memorySection(opts.cwd ?? process.cwd()).trim();
  const prompt = [
    `A visual test step${opts.name ? ` "${opts.name}"` : ''} failed because the screenshot no longer matches its baseline.`,
    'Image 1 is the saved baseline. Image 2 is the current page.',
    opts.detail ? `Pixel diff: ${opts.detail.slice(0, 300)}` : '',
    memory,
    'Describe the meaningful visual difference in one or two short sentences for a developer. Focus on what changed on the page (moved, missing, extra, or restyled elements). Ignore tiny anti-aliasing or pixel noise. If only the size changed, say so. If you cannot see a clear change, say the difference is small and may be pixel noise.',
    'Reply with plain text only.',
  ]
    .filter(Boolean)
    .join('\n');
  try {
    const reply = await chatText(
      cfg,
      [
        { role: 'system', content: 'You review UI screenshot differences for a test report. Be brief and factual. Reply with plain text only.' },
        { role: 'user', content: prompt, images: [baseline, current] },
      ],
      { maxTokens: 220, temperature: 0.1 },
    );
    const clean = reply.replace(/\s+/g, ' ').trim().slice(0, 400);
    return clean || undefined;
  } catch {
    return undefined;
  }
}
