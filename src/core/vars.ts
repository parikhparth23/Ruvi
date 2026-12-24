/**
 * Template variables: replace {{name}} with a value.
 * Used for module variables at load time and for values captured by
 * query / email / sms steps at run time.
 */

export function substituteString(text: string, vars: Record<string, string>): string {
  if (!text.includes('{{')) return text;
  return text.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (whole, name: string) => {
    if (Object.prototype.hasOwnProperty.call(vars, name)) return vars[name];
    // {{env.NAME}} reads from the process environment (including values loaded from .env).
    if (name.startsWith('env.')) {
      const key = name.slice(4);
      if (key && process.env[key] !== undefined) return process.env[key] as string;
    }
    return whole;
  });
}

/** Replace {{name}} and {{env.NAME}} in every string inside a value (objects, arrays, strings). */
export function substituteDeep(value: unknown, vars: Record<string, string>): unknown {
  if (typeof value === 'string') return substituteString(value, vars);
  if (Array.isArray(value)) return value.map((v) => substituteDeep(v, vars));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = substituteDeep(v, vars);
    }
    return out;
  }
  return value;
}

/** Substitute {{name}} in every string field of a step (or any plain object). */
export function resolveStepVars<T extends object>(step: T, vars: Record<string, string>): T {
  return substituteDeep(step, vars) as T;
}

/** Turn a captured step value into a template variable string. */
export function varText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}
