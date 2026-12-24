import fs from 'node:fs';
import path from 'node:path';

/** .env files may only set RUVI / model / provider variables, never general process settings. */
const ALLOWED_ENV_KEY = /^(RUVI_|MIDSCENE_|OLLAMA_|GITHUB_|LINEAR_)/;

/** Load allowed KEY=VALUE pairs from .env into process.env. Existing values win. */
export function loadDotEnv(dir = process.cwd()): void {
  const file = path.join(dir, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || !ALLOWED_ENV_KEY.test(m[1])) continue;
    let value = m[2].trim();
    const quoted =
      (value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"));
    if (quoted) {
      value = value.slice(1, -1);
    } else {
      // Unquoted values: an inline # comment starts after whitespace. "a#b" stays as-is.
      value = value.replace(/\s+#.*$/, '').trim();
    }
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

/** Set KEY=VALUE pairs in a .env file. Keeps other lines. Returns the keys that changed. */
export function upsertEnvFile(file: string, values: Record<string, string>): string[] {
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
  const changed: string[] = [];
  const seen = new Set<string>();
  const out = existing.map((line) => {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (m && Object.prototype.hasOwnProperty.call(values, m[1])) {
      seen.add(m[1]);
      const next = `${m[1]}=${values[m[1]]}`;
      if (next !== line) changed.push(m[1]);
      return next;
    }
    return line;
  });
  for (const key of Object.keys(values)) {
    if (!seen.has(key)) {
      out.push(`${key}=${values[key]}`);
      changed.push(key);
    }
  }
  fs.writeFileSync(file, out.join('\n').replace(/\n*$/, '\n'));
  return changed;
}
