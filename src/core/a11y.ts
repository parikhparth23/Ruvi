import type { Page } from 'playwright';

export type A11ySeverity = 'high' | 'medium' | 'low';

export const A11Y_RULES = [
  'html-lang',
  'document-title',
  'image-alt',
  'input-label',
  'button-name',
  'link-name',
  'frame-title',
  'duplicate-id',
  'positive-tabindex',
] as const;

export interface A11yIssue {
  rule: string;
  severity: A11ySeverity;
  selector: string;
  message: string;
}

/** Reject unknown rule names instead of silently running an empty filter. */
export function normalizeA11yRules(rules?: string[]): string[] | undefined {
  if (!rules || rules.length === 0) return undefined;
  const known = new Set<string>(A11Y_RULES);
  const out: string[] = [];
  for (const raw of rules) {
    const rule = String(raw).trim().toLowerCase();
    if (!known.has(rule)) {
      throw new Error(`Unknown accessibility rule "${raw}". Known rules: ${A11Y_RULES.join(', ')}.`);
    }
    if (!out.includes(rule)) out.push(rule);
  }
  return out;
}

/** Run common accessibility checks in the page and return issues. */
export async function auditAccessibility(page: Page, rules?: string[]): Promise<A11yIssue[]> {
  const wanted = normalizeA11yRules(rules);
  const issues = await page.evaluate((): A11yIssue[] => {
    const out: A11yIssue[] = [];
    const push = (rule: string, severity: 'high' | 'medium' | 'low', el: Element | null, message: string) => {
      let selector = '';
      if (el) {
        const id = (el as HTMLElement).id;
        if (id && /^[A-Za-z][A-Za-z0-9_-]*$/.test(id) && document.querySelectorAll('#' + id).length === 1) {
          selector = '#' + id;
        } else {
          const parts: string[] = [];
          let cur: Element | null = el;
          while (cur && cur.nodeType === 1 && parts.length < 5) {
            let part = cur.tagName.toLowerCase();
            const parent: Element | null = cur.parentElement;
            if (parent) {
              const siblings = Array.from(parent.children).filter((c) => c.tagName === cur!.tagName);
              part += `:nth-of-type(${siblings.indexOf(cur) + 1})`;
            }
            parts.unshift(part);
            cur = parent;
          }
          selector = parts.join(' > ');
        }
      }
      out.push({ rule, severity, selector, message });
    };
    const text = (el: Element | null | undefined) => String((el as HTMLElement | null)?.innerText ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const refText = (el: Element | null | undefined) => text(el) || String(el?.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim();

    const lang = document.documentElement.getAttribute('lang');
    if (!lang || !lang.trim()) {
      push('html-lang', 'medium', document.documentElement, 'The <html> element has no lang attribute.');
    }
    if (!document.title || !document.title.trim()) {
      push('document-title', 'medium', null, 'The page has no title.');
    }

    for (const img of Array.from(document.querySelectorAll('img, input[type="image"]'))) {
      const alt = img.getAttribute('alt');
      const isInputImage = img.tagName === 'INPUT';
      // img alt="" marks a decorative image; an image button needs a name.
      const hasAlt = isInputImage ? !!alt && alt.trim() !== '' : img.hasAttribute('alt');
      const hasAria =
        !!img.getAttribute('aria-label')?.trim() ||
        !!img.getAttribute('aria-labelledby')?.trim();
      if (!hasAlt && !hasAria) {
        push('image-alt', 'high', img, 'The image has no alt text.');
      }
    }
    for (const el of Array.from(document.querySelectorAll('[role="img"]'))) {
      if (el.tagName === 'IMG' || (el.tagName === 'INPUT' && (el.getAttribute('type') || '').toLowerCase() === 'image')) {
        continue;
      }
      const hasAria = !!el.getAttribute('aria-label')?.trim() || !!el.getAttribute('aria-labelledby')?.trim();
      const hasTitle = !!el.getAttribute('title')?.trim();
      const svgTitle = el.tagName === 'svg' ? el.querySelector('title') : null;
      const hasSvgTitle = !!(svgTitle && text(svgTitle));
      if (!hasAria && !hasTitle && !hasSvgTitle) {
        push('image-alt', 'high', el, 'The image role has no accessible name.');
      }
    }
    for (const area of Array.from(document.querySelectorAll('area[href]:not([alt])'))) {
      if (!area.getAttribute('aria-label')?.trim()) {
        push('image-alt', 'high', area, 'The image map area has no alt text.');
      }
    }

    const labelFor = (el: Element) => {
      if (el.getAttribute('aria-label')?.trim()) return true;
      const labelledBy = el.getAttribute('aria-labelledby')?.trim();
      if (labelledBy) {
        const named = labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id))
          .filter((x): x is HTMLElement => !!x)
          .map((x) => refText(x));
        if (named.join(' ').trim()) return true;
      }
      const labels = (el as HTMLInputElement).labels;
      if (
        labels &&
        Array.from(labels).some((label) => {
          if (text(label)) return true;
          if (label.getAttribute('aria-label')?.trim()) return true;
          const img = label.querySelector('img[alt]');
          return !!(img && img.getAttribute('alt')?.trim());
        })
      ) {
        return true;
      }
      if (el.getAttribute('title')?.trim()) return true;
      return false;
    };
    for (const el of Array.from(document.querySelectorAll('input,select,textarea'))) {
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (el.tagName === 'INPUT' && ['hidden', 'submit', 'button', 'reset', 'image'].includes(type)) continue;
      if (!labelFor(el)) {
        push('input-label', 'high', el, `The ${el.tagName.toLowerCase()} has no label or aria-label.`);
      }
    }

    const nameOf = (el: Element) => {
      if (el.tagName === 'INPUT') {
        const input = el as HTMLInputElement;
        const type = (input.getAttribute('type') || '').toLowerCase();
        const valueAttr = input.getAttribute('value');
        if (valueAttr !== null) {
          if (valueAttr.trim()) return valueAttr.trim();
          // value="" removes the visible name of submit/reset/button inputs.
          if (type === 'submit' || type === 'reset' || type === 'button') return '';
        }
        if (type === 'submit') return 'Submit';
        if (type === 'reset') return 'Reset';
      }
      const aria = el.getAttribute('aria-label')?.trim();
      if (aria) return aria;
      const labelledBy = el.getAttribute('aria-labelledby')?.trim();
      if (labelledBy) {
        const parts = labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id))
          .filter((x): x is HTMLElement => !!x)
          .map((x) => refText(x));
        if (parts.join(' ').trim()) return parts.join(' ').trim();
      }
      if (text(el)) return text(el);
      if (el.getAttribute('title')?.trim()) return el.getAttribute('title')!.trim();
      const img = el.querySelector('img[alt]');
      if (img && img.getAttribute('alt')?.trim()) return img.getAttribute('alt')!.trim();
      const svgTitle = el.querySelector('svg title');
      if (svgTitle && text(svgTitle)) return text(svgTitle);
      return '';
    };
    for (const el of Array.from(document.querySelectorAll('button,[role="button"],input[type="button"],input[type="submit"],input[type="reset"]'))) {
      if (!nameOf(el)) push('button-name', 'high', el, 'The button has no accessible name.');
    }
    for (const el of Array.from(document.querySelectorAll('a[href]'))) {
      if (!nameOf(el)) push('link-name', 'high', el, 'The link has no accessible name.');
    }
    for (const el of Array.from(document.querySelectorAll('iframe'))) {
      if (!el.getAttribute('title')?.trim()) {
        push('frame-title', 'medium', el, 'The iframe has no title.');
      }
    }
    const ids = new Map<string, number>();
    for (const el of Array.from(document.querySelectorAll('[id]'))) {
      const id = el.id;
      if (!id) continue;
      ids.set(id, (ids.get(id) ?? 0) + 1);
    }
    for (const [id, count] of ids) {
      if (count > 1) {
        push('duplicate-id', 'medium', document.getElementById(id), `The id "${id}" is used ${count} times.`);
      }
    }
    for (const el of Array.from(document.querySelectorAll('[tabindex]'))) {
      const value = Number(el.getAttribute('tabindex'));
      if (Number.isFinite(value) && value > 0) {
        push('positive-tabindex', 'low', el, `tabindex="${value}" changes the natural focus order.`);
      }
    }
    return out;
  });

  if (!wanted) return issues.slice(0, 200);
  const allowed = new Set(wanted);
  return issues.filter((issue) => allowed.has(issue.rule.toLowerCase())).slice(0, 200);
}

export function formatA11yIssues(issues: A11yIssue[], max = 12): string {
  const lines = issues.slice(0, max).map((issue) => `- [${issue.severity}] ${issue.rule}: ${issue.message}${issue.selector ? ` (${issue.selector})` : ''}`);
  if (issues.length > max) lines.push(`- ...and ${issues.length - max} more issue(s)`);
  return lines.join('\n');
}
