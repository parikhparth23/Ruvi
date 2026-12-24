/**
 * Secret redaction: hides values marked secret in steps or module vars from
 * results, reports, history, memory, and console output.
 */

const MASK = '***';

export class Redactor {
  private values = new Set<string>();

  add(value: unknown): void {
    if (value === undefined || value === null) return;
    const text = typeof value === 'string' ? value : String(value);
    if (text.length > 0) this.values.add(text);
  }

  get active(): boolean {
    return this.values.size > 0;
  }

  text(input: string): string {
    if (!this.active || !input) return input;
    const sorted = [...this.values].sort((a, b) => b.length - a.length);
    let out = input;
    for (const secret of sorted) {
      if (out.includes(secret)) out = out.split(secret).join(MASK);
    }
    return out;
  }

  /** Replace secret text in every string inside a value, in place. */
  apply<T>(value: T): T {
    if (!this.active) return value;
    const walk = (node: unknown): void => {
      if (typeof node === 'string') return;
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
          if (typeof node[i] === 'string') node[i] = this.text(node[i] as string);
          else walk(node[i]);
        }
        return;
      }
      if (node && typeof node === 'object') {
        const obj = node as Record<string, unknown>;
        for (const key of Object.keys(obj)) {
          const v = obj[key];
          if (typeof v === 'string') obj[key] = this.text(v);
          else walk(v);
        }
      }
    };
    walk(value);
    return value;
  }
}
