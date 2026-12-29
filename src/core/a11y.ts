import type { Page } from 'playwright';
import { NATIVE_A11Y_RULES } from './a11y-native.js';

export type A11ySeverity = 'high' | 'medium' | 'low';
export type A11yLevel = 'a' | 'aa';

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
  'empty-heading',
  'aria-valid',
  'aria-structure',
  'list-structure',
  'meta-viewport',
  'target-size',
  'video-captions',
  'same-link-text',
] as const;

/**
 * WCAG tags per rule. `wcag2a` is WCAG level A, `wcag2aa` is level AA
 * (including the WCAG 2.2 rules), and `best-practice` rules are not WCAG
 * requirements.
 */
export const A11Y_RULE_TAGS: Record<string, string[]> = {
  'html-lang': ['wcag2a'],
  'document-title': ['wcag2a'],
  'image-alt': ['wcag2a'],
  'input-label': ['wcag2a'],
  'button-name': ['wcag2a'],
  'link-name': ['wcag2a'],
  'frame-title': ['wcag2a'],
  'aria-valid': ['wcag2a'],
  'aria-structure': ['wcag2a'],
  'list-structure': ['wcag2a'],
  'video-captions': ['wcag2a'],
  'color-contrast': ['wcag2aa'],
  'meta-viewport': ['wcag2aa'],
  'target-size': ['wcag2aa'],
  'duplicate-id': ['best-practice'],
  'positive-tabindex': ['best-practice'],
  'heading-order': ['best-practice'],
  'aria-hidden-focus': ['wcag2a'],
  'main-landmark': ['best-practice'],
  'empty-heading': ['best-practice'],
  'same-link-text': ['best-practice'],
  'control-label': ['wcag2a'],
  'touch-target': ['wcag2aa'],
  'duplicate-label': ['best-practice'],
  'duplicate-bounds': ['best-practice'],
  'redundant-description': ['best-practice'],
  'editable-content-desc': ['best-practice'],
};

export interface A11yIssue {
  rule: string;
  severity: A11ySeverity;
  selector: string;
  message: string;
}

export interface A11yOptions {
  /** Only run these rules. */
  rules?: string[];
  /** Skip these rules. */
  ignore?: string[];
  /** Keep rules for WCAG level A, or levels A and AA. */
  wcag?: A11yLevel;
  /** CSS selectors of parts of the page to skip. Web only. */
  exclude?: string[];
}

const KNOWN_RULES = [...A11Y_RULES, ...NATIVE_A11Y_RULES];
const KNOWN_SET = new Set<string>(KNOWN_RULES);

function checkRuleNames(rules: string[]): string[] {
  const out: string[] = [];
  for (const raw of rules) {
    const rule = String(raw).trim().toLowerCase();
    if (!KNOWN_SET.has(rule)) {
      throw new Error(`Unknown accessibility rule "${raw}". Known rules: ${KNOWN_RULES.join(', ')}.`);
    }
    if (!out.includes(rule)) out.push(rule);
  }
  return out;
}

/** Reject unknown rule names instead of silently running an empty filter. */
export function normalizeA11yRules(rules?: string[]): string[] | undefined {
  if (!rules || rules.length === 0) return undefined;
  return checkRuleNames(rules);
}

/** Reject unknown fields and rule names in an `a11y` step. */
export function normalizeA11yOptions(value: unknown, where: string): A11yOptions {
  if (value === undefined || value === null || value === true) return {};
  if (typeof value === 'string') {
    return { rules: normalizeA11yRules([needText(value, `${where} (a11y)`)]) };
  }
  if (Array.isArray(value)) {
    return { rules: normalizeA11yRules(value.map((r, i) => needText(r, `${where} (a11y[${i}])`))) };
  }
  if (typeof value !== 'object') {
    throw new Error(`${where} (a11y) must be a rule name, a rule list, or an object.`);
  }
  const v = value as Record<string, unknown>;
  const out: A11yOptions = {};
  for (const key of Object.keys(v)) {
    if (!['rules', 'ignore', 'wcag', 'exclude'].includes(key)) {
      throw new Error(
        `${where} (a11y): unknown field "${key}". Use "rules", "ignore", "wcag", or "exclude".`,
      );
    }
  }
  if (v.rules !== undefined && v.rules !== null) {
    const list = Array.isArray(v.rules) ? v.rules : [v.rules];
    const rules = list.map((r, i) => needText(r, `${where} (a11y.rules[${i}])`));
    out.rules = normalizeA11yRules(rules);
  }
  if (v.ignore !== undefined && v.ignore !== null) {
    const list = Array.isArray(v.ignore) ? v.ignore : [v.ignore];
    const ignore = list.map((r, i) => needText(r, `${where} (a11y.ignore[${i}])`));
    out.ignore = checkRuleNames(ignore);
  }
  if (v.wcag !== undefined && v.wcag !== null) {
    const level = needText(v.wcag, `${where} (a11y.wcag)`).toLowerCase();
    if (level !== 'a' && level !== 'aa') {
      throw new Error(`${where} (a11y.wcag) must be "A" or "AA".`);
    }
    out.wcag = level;
  }
  if (v.exclude !== undefined && v.exclude !== null) {
    const list = Array.isArray(v.exclude) ? v.exclude : [v.exclude];
    const exclude = list.map((s, i) => needText(s, `${where} (a11y.exclude[${i}])`));
    if (exclude.some((s) => !s.trim())) {
      throw new Error(`${where} (a11y.exclude) selectors must not be empty.`);
    }
    out.exclude = exclude;
  }
  return out;
}

function needText(value: unknown, where: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${where} must be a non-empty string.`);
  }
  return value.trim();
}

/**
 * Rule names to keep after `rules`, `wcag` and `ignore` are applied.
 * Returns undefined when every rule should run.
 */
export function selectA11yRules(options?: A11yOptions, platform?: 'web' | 'native'): string[] | undefined {
  if (!options) return undefined;
  const supported: readonly string[] = platform === 'web' ? A11Y_RULES :
    platform === 'native' ? NATIVE_A11Y_RULES : KNOWN_RULES;
  if (platform === 'native' && options.exclude?.length) {
    throw new Error('Accessibility "exclude" selectors are only supported on web and Electron.');
  }
  const hasRules = !!options.rules && options.rules.length > 0;
  const hasWcag = options.wcag === 'a' || options.wcag === 'aa';
  const ignore = new Set((options.ignore ?? []).map((r) => r.toLowerCase()));
  if (!hasRules && !hasWcag && ignore.size === 0) return undefined;

  const requested = hasRules ? checkRuleNames(options.rules!) : supported;
  for (const rule of requested) {
    if (!supported.includes(rule)) throw new Error('Accessibility rule "' + rule + '" is unavailable on ' + platform + '.');
  }
  let selected = new Set<string>(requested);
  if (hasWcag) {
    const wantedTags = options.wcag === 'aa' ? ['wcag2a', 'wcag2aa'] : ['wcag2a'];
    selected = new Set(
      [...selected].filter((rule) => (A11Y_RULE_TAGS[rule] ?? []).some((tag) => wantedTags.includes(tag))),
    );
  }
  for (const rule of ignore) selected.delete(rule);
  return [...selected];
}

/** Check the page and its visible same-origin embedded content. */
export async function auditAccessibility(page: Page, input?: A11yOptions | string[]): Promise<A11yIssue[]> {
  const options = Array.isArray(input) ? { rules: input } : input;
  const allowed = selectA11yRules(options, 'web');
  const exclude = options?.exclude ?? [];
  const issues: A11yIssue[] = [];

  for (const frame of page.frames()) {
    if (frame.isDetached()) continue;
    try {
      const found = await frame.evaluate(({ exclude: excluded, allowed }): A11yIssue[] => {
        const out: A11yIssue[] = [];
        const selected = allowed ? new Set(allowed) : undefined;
        for (const selector of excluded) {
          try {
            document.querySelector(selector);
          } catch {
            throw new Error('Invalid a11y.exclude CSS selector: ' + selector);
          }
        }

        const parentOrHost = (el: Element): Element | null => {
          // A frame owner may live in a different window, with its own ShadowRoot class.
          const root = el.getRootNode() as Document | ShadowRoot;
          return el.parentElement ?? ('host' in root ? root.host : null);
        };
        const isExcluded = (el: Element | null): boolean => {
          if (!excluded.length) return false;
          for (let cur = el; cur; cur = parentOrHost(cur)) {
            if (excluded.some(sel => cur!.matches(sel))) return true;
          }
          return false;
        };
        const skipFrame = (el: Element): boolean => {
          if (isExcluded(el)) return true;
          const rect = el.getBoundingClientRect();
          if (!rect.width || !rect.height || el.ownerDocument.defaultView?.getComputedStyle(el).visibility !== 'visible') return true;
          for (let cur: Element | null = el; cur; cur = parentOrHost(cur)) {
            if (cur.matches('[aria-hidden="true" i], [inert]')) return true;
          }
          return false;
        };
        // frameElement is null across an origin boundary, including opaque sandboxed frames.
        // Walk every owner so exclusions on an outer widget cover nested frames as well.
        const topLevel = window === window.top;
        for (let current: Window = window; current !== window.top; current = current.parent) {
          const owner = current.frameElement;
          if (!owner || skipFrame(owner)) return [];
        }

        // Include open shadow roots so components inside them are checked too.
        const roots: (Document | ShadowRoot)[] = [document];
        for (let i = 0; i < roots.length; i++) {
          for (const el of Array.from(roots[i].querySelectorAll('*'))) {
            const sr = (el as HTMLElement).shadowRoot;
            if (sr && !roots.includes(sr)) roots.push(sr);
          }
        }
        const queryAll = (selector: string): Element[] => {
          const found: Element[] = [];
          for (const root of roots) {
            for (const el of Array.from(root.querySelectorAll(selector))) {
              if (!isExcluded(el)) found.push(el);
            }
          }
          return found;
        };
        const byId = (el: Element, id: string): Element | null =>
          (el.getRootNode() as Document | ShadowRoot).getElementById(id);

        const push = (rule: string, severity: 'high' | 'medium' | 'low', el: Element | null, message: string) => {
          if (selected && !selected.has(rule)) return;
          if (el && isExcluded(el)) return;
          if (out.length >= 1000) return;
          let selector = '';
          if (el) {
            const id = (el as HTMLElement).id;
            if (id && /^[A-Za-z][A-Za-z0-9_-]*$/.test(id)) {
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
        const text = (el: Element | null | undefined) =>
          String((el as HTMLElement | null)?.innerText ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim();
        const refText = (el: Element | null | undefined) =>
          text(el) || String(el?.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim();

        if (topLevel) {
          const lang = document.documentElement.getAttribute('lang');
          if (!lang || !lang.trim()) {
            push('html-lang', 'medium', document.documentElement, 'The <html> element has no lang attribute.');
          } else {
            try {
              Intl.getCanonicalLocales(lang.trim());
            } catch {
              push('html-lang', 'medium', document.documentElement, `The <html> lang value "${lang}" is not a valid language tag.`);
            }
          }
          if (!document.title || !document.title.trim()) {
            push('document-title', 'medium', null, 'The page has no title.');
          }
        }

        for (const img of queryAll('img, input[type="image"]')) {
          const alt = img.getAttribute('alt');
          const isInputImage = img.tagName === 'INPUT';
          // img alt="" marks a decorative image; an image button needs a name.
          const hasAlt = isInputImage ? !!alt && alt.trim() !== '' : img.hasAttribute('alt');
          const hasAria = !!img.getAttribute('aria-label')?.trim() || !!img.getAttribute('aria-labelledby')?.trim();
          if (!hasAlt && !hasAria) {
            push('image-alt', 'high', img, 'The image has no alt text.');
          }
        }
        for (const el of queryAll('[role="img"]')) {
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
        for (const area of queryAll('area[href]:not([alt])')) {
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
              .map((id) => byId(el, id))
              .filter((x): x is Element => !!x)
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
        for (const el of queryAll('input,select,textarea')) {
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
              .map((id) => byId(el, id))
              .filter((x): x is Element => !!x)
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
        for (const el of queryAll('button,[role="button"],input[type="button"],input[type="submit"],input[type="reset"]')) {
          if (!nameOf(el)) push('button-name', 'high', el, 'The button has no accessible name.');
        }
        for (const el of queryAll('a[href]')) {
          if (!nameOf(el)) push('link-name', 'high', el, 'The link has no accessible name.');
        }
        for (const el of queryAll('iframe')) {
          if (!skipFrame(el) && !labelFor(el)) {
            push('frame-title', 'medium', el, 'The iframe has no title or accessible label.');
          }
        }

        // ID references and uniqueness are scoped to the document or shadow root.
        for (const root of roots) {
          const ids = new Map<string, { first: Element; count: number }>();
          for (const el of Array.from(root.querySelectorAll('[id]'))) {
            if (!el.id || isExcluded(el)) continue;
            const entry = ids.get(el.id);
            if (entry) entry.count++;
            else ids.set(el.id, { first: el, count: 1 });
          }
          for (const [id, { first, count }] of ids) {
            if (count > 1) push('duplicate-id', 'medium', first, 'The id "' + id + '" is used ' + count + ' times.');
          }
        }
        for (const el of queryAll('[tabindex]')) {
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

        // ARIA id references must point to an element.
        const idRefAttrs = [
          'aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns',
          'aria-activedescendant', 'aria-details', 'aria-errormessage', 'aria-flowto',
        ];
        for (const el of queryAll(idRefAttrs.map((a) => `[${a}]`).join(','))) {
          for (const attr of idRefAttrs) {
            const val = el.getAttribute(attr);
            if (!val || !val.trim()) continue;
            const missing = val.trim().split(/\s+/).filter((id) => !byId(el, id));
            if (missing.length > 0) {
              push('aria-valid', 'medium', el, `${attr} points to a missing id "${missing.join('", "')}".`);
            }
          }
        }
        const boolAttrs = ['aria-hidden', 'aria-expanded', 'aria-pressed', 'aria-selected', 'aria-checked', 'aria-disabled', 'aria-busy', 'aria-required', 'aria-modal'];
        for (const el of queryAll(boolAttrs.map((a) => `[${a}]`).join(','))) {
          for (const attr of boolAttrs) {
            const val = el.getAttribute(attr);
            if (val === null) continue;
            const v = val.trim().toLowerCase();
            const tri = attr === 'aria-pressed' || attr === 'aria-checked';
            const ok = v === 'true' || v === 'false' || (tri && v === 'mixed');
            if (!ok) push('aria-valid', 'medium', el, `${attr} has value "${val}". Use "true" or "false".`);
          }
        }
        for (const el of queryAll('[aria-invalid]')) {
          const v = (el.getAttribute('aria-invalid') || '').trim().toLowerCase();
          if (!['true', 'false', 'grammar', 'spelling'].includes(v)) {
            push('aria-valid', 'medium', el, `aria-invalid has value "${el.getAttribute('aria-invalid')}". Use "true", "false", "grammar", or "spelling".`);
          }
        }
        for (const el of queryAll('[aria-level]')) {
          const n = Number(el.getAttribute('aria-level'));
          if (!Number.isInteger(n) || n < 1) {
            push('aria-valid', 'medium', el, `aria-level has value "${el.getAttribute('aria-level')}". Use a positive integer.`);
          }
        }

        // ARIA roles that need certain children or parents.
        const implicitRole = (el: Element): string => {
          const explicit = (el.getAttribute('role') || '').trim().toLowerCase().split(/\s+/)[0];
          if (explicit) return explicit;
          const tag = el.tagName.toLowerCase();
          if (tag === 'ul' || tag === 'ol') return 'list';
          if (tag === 'table') return 'table';
          if (['thead', 'tbody', 'tfoot'].includes(tag)) return 'rowgroup';
          if (tag === 'li') return 'listitem';
          if (tag === 'option') return 'option';
          if (tag === 'tr') return 'row';
          if (tag === 'td') return 'cell';
          if (tag === 'th') return 'columnheader';
          return '';
        };
        const requiredChildren: Record<string, string[]> = {
          list: ['listitem'],
          listbox: ['option', 'group'],
          menu: ['menuitem', 'menuitemcheckbox', 'menuitemradio', 'group'],
          menubar: ['menuitem', 'menuitemcheckbox', 'menuitemradio', 'group'],
          radiogroup: ['radio'],
          tablist: ['tab'],
          tree: ['treeitem', 'group'],
          grid: ['row', 'rowgroup'],
          table: ['row', 'rowgroup'],
          treegrid: ['row', 'rowgroup'],
        };
        const requiredParent: Record<string, string[]> = {
          listitem: ['list', 'group'],
          option: ['listbox', 'group'],
          menuitem: ['menu', 'menubar', 'group'],
          menuitemcheckbox: ['menu', 'menubar', 'group'],
          menuitemradio: ['menu', 'menubar', 'group'],
          tab: ['tablist'],
          radio: ['radiogroup'],
          treeitem: ['tree', 'group'],
          row: ['table', 'grid', 'treegrid', 'rowgroup'],
          rowgroup: ['table', 'grid', 'treegrid'],
        };
        for (const el of queryAll('[role]')) {
          const role = implicitRole(el);
          const needChildren = requiredChildren[role];
          if (needChildren) {
            const kids = Array.from(el.children).filter((c) => {
              const r = (c.getAttribute('role') || '').trim().toLowerCase();
              return r !== 'none' && r !== 'presentation' && r !== 'script';
            });
            const ok = kids.some((c) => needChildren.includes(implicitRole(c)));
            if (kids.length > 0 && !ok) {
              push('aria-structure', 'medium', el, `role="${role}" has no "${needChildren[0]}" children.`);
            }
          }
          const needParent = requiredParent[role];
          if (needParent) {
            let cur = el.parentElement;
            let ok = false;
            while (cur) {
              const pr = implicitRole(cur);
              if (needParent.includes(pr)) {
                ok = true;
                break;
              }
              const tag = cur.tagName.toLowerCase();
              if (role === 'option' && (tag === 'select' || tag === 'datalist')) {
                ok = true;
                break;
              }
              cur = cur.parentElement;
            }
            if (!ok) {
              push('aria-structure', 'medium', el, `role="${role}" needs a parent with role "${needParent.join('" or "')}".`);
            }
          }
        }

        // Lists and definition lists must use their own children.
        for (const el of queryAll('ul, ol, dl')) {
          if (!visibleBox(el)) continue;
          const listTag = el.tagName.toLowerCase();
          for (const child of Array.from(el.children)) {
            const tag = child.tagName.toLowerCase();
            if (['script', 'template', 'style', 'noscript'].includes(tag)) continue;
            const role = (child.getAttribute('role') || '').trim().toLowerCase();
            if (role === 'none' || role === 'presentation') continue;
            const ok =
              listTag === 'dl'
                ? ['dt', 'dd'].includes(tag) || role === 'term' || role === 'definition'
                : tag === 'li' || role === 'listitem';
            if (!ok) {
              push(
                'list-structure',
                'medium',
                child,
                `A <${tag}> is directly inside <${listTag}>; use ${listTag === 'dl' ? '<dt> or <dd>' : '<li>'}.`,
              );
              break;
            }
          }
        }

        // Viewport settings must allow zoom.
        for (const meta of queryAll('meta[name]')) {
          if ((meta.getAttribute('name') || '').toLowerCase() !== 'viewport') continue;
          const content = (meta.getAttribute('content') || '').toLowerCase();
          const noScale = /user-scalable\s*=\s*(no|0)\b/.test(content);
          const maxMatch = content.match(/maximum-scale\s*=\s*([0-9.]+)/);
          const lowMax = !!maxMatch && Number(maxMatch[1]) < 2;
          if (noScale || lowMax) {
            push('meta-viewport', 'medium', meta, 'The viewport stops users from zooming the page.');
          }
        }

        // Visible headings must have text.
        for (const el of queryAll('h1,h2,h3,h4,h5,h6,[role="heading"]')) {
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          if (!nameOf(el)) push('empty-heading', 'low', el, 'The heading is empty.');
        }

        // WCAG 2.2 2.5.8 allows space around a smaller control. Compare the
        // 12px radius circle to other targets and other undersized circles.
        if (!selected || selected.has('target-size')) {
          const targets = queryAll(
            'a[href], button, input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="tab"], [role="switch"], [tabindex]:not([tabindex="-1"])',
          ).filter(el => visibleBox(el) && !el.matches(':disabled') && !el.closest('[inert]')).map(el => {
            const rect = el.getBoundingClientRect();
            return { el, rect, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2,
              small: rect.width < 24 || rect.height < 24 };
          });
          for (const target of targets) {
            const { el, rect, x, y, small } = target;
            if (!small || (el.tagName === 'A' && window.getComputedStyle(el).display === 'inline')) continue;
            const crowded = targets.some(other => {
              if (other === target) return false;
              if (other.small && Math.hypot(x - other.x, y - other.y) < 24) return true;
              const r = other.rect;
              return Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom)) < 12;
            });
            if (crowded) {
              push('target-size', 'low', el,
                'The ' + Math.round(rect.width) + 'x' + Math.round(rect.height) + ' px target is too close to another control.');
            }
          }
        }

        // Unmuted videos need a captions track.
        for (const video of queryAll('video')) {
          if (video.hasAttribute('muted')) continue;
          const captions = Array.from(video.querySelectorAll('track')).some(
            (track) => (track.getAttribute('kind') || '').toLowerCase() === 'captions',
          );
          if (!captions) {
            push('video-captions', 'medium', video, 'The video has no captions track (<track kind="captions">).');
          }
        }

        // Links with the same text should go to the same place.
        const linkTarget = new Map<string, string>();
        for (const el of queryAll('a[href]')) {
          const label = text(el);
          if (!label) continue;
          const href = (el as HTMLAnchorElement).href || '';
          const prev = linkTarget.get(label);
          if (prev === undefined) linkTarget.set(label, href);
          else if (prev !== href) {
            push('same-link-text', 'low', el, `More than one link says "${label.slice(0, 30)}" but they go to different pages.`);
          }
        }

        let lastHeading = 0;
        for (const el of queryAll('h1,h2,h3,h4,h5,h6,[role="heading"]')) {
          if (!visibleBox(el)) continue;
          const tag = el.tagName.toLowerCase();
          let level = /^h[1-6]$/.test(tag) ? Number(tag[1]) : Number(el.getAttribute('aria-level') || 2);
          if (!Number.isFinite(level) || level < 1 || level > 6) level = 2;
          if (lastHeading > 0 && level > lastHeading + 1) {
            push('heading-order', 'medium', el, `Heading level jumps from h${lastHeading} to h${level} ("${text(el).slice(0, 40)}").`);
          }
          lastHeading = level;
        }

        if (topLevel && queryAll('main, [role="main"]').length === 0) {
          push('main-landmark', 'low', null, 'The page has no main landmark (<main> or role="main").');
        }

        for (const el of queryAll('[aria-hidden="true"]')) {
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
            cur = parentOrHost(cur);
          }
          return [255, 255, 255];
        };
        let contrastChecked = 0;
        for (const el of !selected || selected.has('color-contrast') ? queryAll('*') : []) {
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
      }, { exclude, allowed });
      issues.push(...found);
    } catch (err) {
      // A child frame that cannot be read must not stop the page check.
      if (frame === page.mainFrame()) throw err;
    }
  }

  return issues.slice(0, 1000);
}

export function formatA11yIssues(issues: A11yIssue[], max = 12): string {
  const lines = issues.slice(0, max).map((issue) => `- [${issue.severity}] ${issue.rule}: ${issue.message}${issue.selector ? ` (${issue.selector})` : ''}`);
  if (issues.length > max) lines.push(`- ...and ${issues.length - max} more issue(s)`);
  return lines.join('\n');
}
