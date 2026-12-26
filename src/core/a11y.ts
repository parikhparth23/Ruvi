import type { Page } from 'playwright';
import { NATIVE_A11Y_RULES } from './a11y-native.js';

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
  'heading-order',
  'color-contrast',
  'aria-hidden-focus',
  'main-landmark',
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
  const known = new Set<string>([...A11Y_RULES, ...NATIVE_A11Y_RULES]);
  const out: string[] = [];
  for (const raw of rules) {
    const rule = String(raw).trim().toLowerCase();
    if (!known.has(rule)) {
      throw new Error(`Unknown accessibility rule "${raw}". Known rules: ${[...A11Y_RULES, ...NATIVE_A11Y_RULES].join(', ')}.`);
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

    const visibleBox = (el: Element): boolean => {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = (el as HTMLElement).getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    // Heading order: levels must not jump down (for example h1 followed by h3).
    let lastHeading = 0;
    for (const el of Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]'))) {
      if (!visibleBox(el)) continue;
      const tag = el.tagName.toLowerCase();
      let level = /^h[1-6]$/.test(tag) ? Number(tag[1]) : Number(el.getAttribute('aria-level') || 2);
      if (!Number.isFinite(level) || level < 1 || level > 6) level = 2;
      if (lastHeading > 0 && level > lastHeading + 1) {
        push('heading-order', 'medium', el, `Heading level jumps from h${lastHeading} to h${level} ("${text(el).slice(0, 40)}").`);
      }
      lastHeading = level;
    }

    if (!document.querySelector('main, [role="main"]')) {
      push('main-landmark', 'low', null, 'The page has no main landmark (<main> or role="main").');
    }

    for (const el of Array.from(document.querySelectorAll('[aria-hidden="true"]'))) {
      const focusable = Array.from(
        el.querySelectorAll('a[href],button,input,select,textarea,[tabindex],[contenteditable="true"],audio[controls],video[controls]'),
      ).filter((node) => !node.hasAttribute('disabled') && node.getAttribute('tabindex') !== '-1');
      if (focusable.length > 0) {
        push('aria-hidden-focus', 'medium', el, 'An aria-hidden="true" element contains focusable content.');
      }
    }

    // Text contrast against the nearest opaque background color.
    const parseColor = (value: string): [number, number, number, number] | undefined => {
      const m = value.match(/rgba?\(([^)]+)\)/);
      if (!m) return undefined;
      const parts = m[1].split(',').map((v) => parseFloat(v));
      if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return undefined;
      return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
    };
    const luminance = (rgb: number[]) => {
      const f = (c: number) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
    };
    const backgroundOf = (el: Element): [number, number, number] => {
      let cur: Element | null = el;
      while (cur) {
        const c = parseColor(window.getComputedStyle(cur).backgroundColor);
        if (c && c[3] > 0.5) return [c[0], c[1], c[2]];
        cur = cur.parentElement;
      }
      return [255, 255, 255];
    };
    let contrastChecked = 0;
    for (const el of Array.from(document.body ? document.body.querySelectorAll('*') : [])) {
      if (contrastChecked >= 400) break;
      if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'OPTION', 'HEAD'].includes(el.tagName)) continue;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) < 1) continue;
      // Only elements with their own text, so wrappers do not repeat child findings.
      const own = Array.from(el.childNodes)
        .filter((n) => n.nodeType === 3)
        .map((n) => String(n.textContent ?? '').trim())
        .join(' ');
      if (!own) continue;
      const rect = (el as HTMLElement).getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const fg = parseColor(style.color);
      if (!fg || fg[3] === 0) continue;
      contrastChecked++;
      const l1 = luminance([fg[0], fg[1], fg[2]]);
      const l2 = luminance(backgroundOf(el));
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      const size = parseFloat(style.fontSize || '16');
      const bold = Number(style.fontWeight) >= 700 || style.fontWeight === 'bold';
      const large = size >= 24 || (size >= 18.66 && bold);
      const need = large ? 3 : 4.5;
      if (ratio < need) {
        push('color-contrast', 'high', el, `Low text contrast ${ratio.toFixed(2)}:1 (needs ${need}:1) for "${own.slice(0, 30)}".`);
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
