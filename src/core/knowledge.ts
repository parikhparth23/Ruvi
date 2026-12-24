import fs from 'node:fs';
import path from 'node:path';

/**
 * Team knowledge base. Notes in .ruvi/knowledge.md are given to the AI
 * agents (explore, generate, heal) as context: product terms, test accounts
 * (without real secrets), rules, and known quirks.
 */

const HEADER = `# RUVI knowledge

Notes for the AI agents. They use this file as context for explore, generate, and heal.
Add a note with: ruvi knowledge add "your note"
`;

export function knowledgeFile(cwd = process.cwd()): string {
  return path.join(cwd, '.ruvi', 'knowledge.md');
}

export function readKnowledge(cwd = process.cwd(), maxChars = 2500): string {
  try {
    const text = fs.readFileSync(knowledgeFile(cwd), 'utf8').trim();
    return text.length > maxChars ? text.slice(0, maxChars) : text;
  } catch {
    return '';
  }
}

/** Notes as a list of lines (only the "- note" lines; header and comments are skipped). */
export function listKnowledge(cwd = process.cwd()): string[] {
  return readKnowledge(cwd, 100_000)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('- ') || l.startsWith('* '))
    .map((l) => l.slice(2).trim())
    .filter(Boolean);
}

export function addKnowledge(note: string, cwd = process.cwd()): string {
  const text = note.replace(/\s+/g, ' ').trim();
  if (!text) throw new Error('The note is empty. Example: ruvi knowledge add "Prices are in US dollars."');
  const file = knowledgeFile(cwd);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, HEADER);
  const before = fs.readFileSync(file, 'utf8');
  const next = `${before.replace(/\n*$/, '\n')}- ${text}\n`;
  fs.writeFileSync(file, next);
  return file;
}

export function clearKnowledge(cwd = process.cwd()): void {
  const file = knowledgeFile(cwd);
  if (fs.existsSync(file)) fs.writeFileSync(file, HEADER);
}

/** Prompt section with the team notes, or an empty string when there are none. */
export function knowledgeSection(cwd = process.cwd()): string {
  const notes = listKnowledge(cwd);
  if (notes.length === 0) return '';
  const body = notes.slice(0, 40).map((n) => `- ${n}`).join('\n').slice(0, 2500);
  return `\n\nProduct knowledge from the team (use it as context):\n${body}`;
}
