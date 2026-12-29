import type { I18nCurrency, I18nDateStyle } from './types.js';

export type I18nSeverity = 'high' | 'medium' | 'low';

export interface I18nIssue {
  rule: string;
  severity: I18nSeverity;
  message: string;
}

export interface I18nRequest {
  locale?: string;
  untranslated?: boolean;
  date?: string;
  dateStyle?: I18nDateStyle;
  number?: number;
  currency?: I18nCurrency;
  ignore?: string[];
  /** Check that the page shows pseudo-localized text. */
  pseudo?: boolean;
  /** Expected page text direction. Default: rtl for RTL locales, else ltr. */
  direction?: 'ltr' | 'rtl';
}

export interface I18nPageInput extends I18nRequest {
  /** The page's <html lang> value. */
  lang?: string;
  /** The page's text direction from the document: ltr or rtl. */
  dir?: string;
  /** Visible page text. */
  text: string;
}

/** Languages that read right-to-left. */
const RTL_LANGUAGES = new Set(['ar', 'he', 'fa', 'ur', 'ps', 'yi', 'sd', 'ug', 'dv']);

export function isRtlLocale(locale?: string): boolean {
  if (!locale) return false;
  return RTL_LANGUAGES.has(languageOf(locale));
}

/** Expected text direction: an explicit direction wins; otherwise it comes from the locale. */
export function expectedDirection(req: Pick<I18nRequest, 'locale' | 'direction'>): 'ltr' | 'rtl' | undefined {
  if (req.direction) return req.direction;
  if (req.locale) return isRtlLocale(req.locale) ? 'rtl' : 'ltr';
  return undefined;
}

/** True when the text looks pseudo-localized (accented letters or bracket markers). */
export function looksPseudoLocalized(text: string): boolean {
  if (/\[!!|!!\]|\{\{pseudo|\[\[\[!/.test(text)) return true;
  const accented = text.match(/[À-ÖØ-öø-ÿĀ-ž]/g) ?? [];
  return accented.length >= 3;
}

const DATE_STYLES: I18nDateStyle[] = ['short', 'medium', 'long', 'full'];

function normalizeSpace(text: string): string {
  return text.replace(/[\u00a0\u202f\u2009]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** True when date, number, or currency checks need a locale to format the expected text. */
export function i18nNeedsLocale(req: I18nRequest): boolean {
  return req.date !== undefined || req.number !== undefined || req.currency !== undefined;
}

function languageOf(tag: string): string {
  return tag.trim().toLowerCase().split(/[-_]/)[0] ?? '';
}

/** Formatted candidates for a date, most preferred first. */
function dateCandidates(locale: string, iso: string, style?: I18nDateStyle): string[] {
  const date = new Date(iso);
  const out: string[] = [];
  const styles = style ? [style] : DATE_STYLES;
  for (const s of styles) {
    try {
      // ISO dates are calendar dates in UTC; keep the same day on every machine.
      out.push(new Intl.DateTimeFormat(locale, { dateStyle: s, timeZone: 'UTC' }).format(date));
    } catch {
      // ignore an unsupported style for this runtime
    }
  }
  if (style) return out.map(normalizeSpace);
  // Numeric fallback, so a form like 31.12.2026 is accepted for de-DE.
  try {
    out.push(
      new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' }).format(date),
      new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'UTC' }).format(date),
    );
  } catch {
    // ignore
  }
  return [...new Set(out.map(normalizeSpace).filter(Boolean))];
}

function numberCandidates(locale: string, value: number): string[] {
  // Avoid a rounded default (1.2345 must not pass as 1.235).
  return [normalizeSpace(new Intl.NumberFormat(locale, { maximumSignificantDigits: 17 }).format(value))];
}

// Match whole formatted values, including non-Latin digits and grouping.
// For example, 12 should not pass on 112.50, -12, or the end of 1,012.
function includesValue(text: string, value: string): boolean {
  let from = 0;
  while (from < text.length) {
    const index = text.indexOf(value, from);
    if (index < 0) return false;
    const left = text.slice(Math.max(0, index - 6), index);
    const right = text.slice(index + value.length, index + value.length + 6);
    if (!/(?:[\p{Nd}−+-]|\p{Nd}[.,٫٬/’'])$/u.test(left) &&
        !/^(?:\p{Nd}|[.,٫٬/’']\p{Nd})/u.test(right)) return true;
    from = index + 1;
  }
  return false;
}

function currencyCandidates(locale: string, amount: number, code: string): string[] {
  const out: string[] = [];
  for (const currencyDisplay of ['symbol', 'code'] as const) {
    try {
      out.push(new Intl.NumberFormat(locale, { style: 'currency', currency: code, currencyDisplay }).format(amount));
    } catch {
      // ignore
    }
  }
  return [...new Set(out.map(normalizeSpace).filter(Boolean))];
}

// Keys such as "checkout.form.title" or "cart_item_count". Domain names, file
// names and version numbers are skipped to avoid false alarms.
const KEY_TOKEN = /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+$/;
const FILE_OR_DOMAIN_END =
  /\.(?:com|net|org|io|dev|app|test|example|html?|css|js|mjs|json|ya?ml|txt|md|pdf|zip|png|jpe?g|gif|svg|webp)$/i;

function untranslatedTokens(text: string): string[] {
  const found: string[] = [];
  const add = (token: string) => {
    if (token && !found.includes(token) && found.length < 50) found.push(token);
  };
  const template = text.match(/\{\{[^{}\n]{1,60}\}\}|%[sd]\b|\[missing:[^\]\n]{1,60}\]/gi) ?? [];
  for (const t of template) add(t.trim());
  for (const raw of text.split(/[\s,;:!?()[\]{}<>"'`|/\\]+/)) {
    const token = raw.replace(/^[-–—•*]+|[-–—•*.!?:;]+$/g, '');
    if (!KEY_TOKEN.test(token)) continue;
    if (FILE_OR_DOMAIN_END.test(token)) continue;
    if (raw.includes('@')) continue;
    const dots = token.split('.').length - 1;
    const hasUnderscore = token.includes('_');
    if (dots < 2 && !hasUnderscore) continue;
    if (token.split('.').some((part) => part.length > 24)) continue;
    add(token);
  }
  return found;
}

/** Pure i18n checks on page text and <html lang>. Deterministic, no model calls. */
export function checkI18nText(input: I18nPageInput): I18nIssue[] {
  const issues: I18nIssue[] = [];
  const locale = input.locale;
  const text = normalizeSpace(input.text);

  // html-lang and text-direction only run when the caller passed lang/dir.
  // Native screen trees have no document language or direction.
  if (locale && input.lang !== undefined) {
    const lang = input.lang.trim();
    if (!lang) {
      issues.push({
        rule: 'html-lang',
        severity: 'medium',
        message: `The <html> element has no lang attribute (expected "${locale}").`,
      });
    } else if (languageOf(lang) !== languageOf(locale)) {
      issues.push({
        rule: 'html-lang',
        severity: 'medium',
        message: `The page lang is "${lang}" but the test locale is "${locale}".`,
      });
    }
  }

  const wantDir = expectedDirection(input);
  if (wantDir && input.dir !== undefined) {
    const actual = input.dir.trim().toLowerCase();
    const effective = actual === 'rtl' || actual === 'ltr' ? actual : 'ltr';
    if (effective !== wantDir) {
      issues.push({
        rule: 'text-direction',
        severity: 'medium',
        message: `The page direction is "${effective}" but ${locale ? `locale "${locale}"` : 'the test'} expects "${wantDir}".`,
      });
    }
  }

  if (input.pseudo && !looksPseudoLocalized(text)) {
    issues.push({
      rule: 'pseudo-locale',
      severity: 'medium',
      message: 'No pseudo-localized text found. Expected accented pseudo letters (for example "Çĥéçķ") or bracket markers ("[!! ... !!]"). Turn on the app pseudo locale, or remove pseudo: true.',
    });
  }

  if (input.untranslated !== false) {
    let scan = text;
    for (const snippet of input.ignore ?? []) {
      const clean = normalizeSpace(snippet);
      if (clean) scan = scan.split(clean).join(' ');
    }
    const tokens = untranslatedTokens(scan);
    if (tokens.length > 0) {
      const shown = tokens.slice(0, 5).join(', ');
      issues.push({
        rule: 'untranslated',
        severity: 'medium',
        message: `Found ${tokens.length} possible untranslated key or placeholder token(s): ${shown}${tokens.length > 5 ? ', ...' : ''}. Use i18n: { ignore: [...] } to skip expected text.`,
      });
    }
  }

  if (!locale) return issues;

  if (input.date) {
    const candidates = dateCandidates(locale, input.date, input.dateStyle);
    if (!candidates.some((c) => includesValue(text, c))) {
      issues.push({
        rule: 'date-format',
        severity: 'medium',
        message: `Date "${input.date}" is not shown in a ${locale} format. Expected one of: ${candidates.slice(0, 3).join(', ')}.`,
      });
    }
  }

  if (input.number !== undefined) {
    const candidates = numberCandidates(locale, input.number);
    if (!candidates.some((c) => includesValue(text, c))) {
      issues.push({
        rule: 'number-format',
        severity: 'medium',
        message: `Number ${input.number} is not shown in a ${locale} format. Expected one of: ${candidates.slice(0, 3).join(', ')}.`,
      });
    }
  }

  if (input.currency) {
    const candidates = currencyCandidates(locale, input.currency.amount, input.currency.code);
    if (!candidates.some((c) => includesValue(text, c))) {
      issues.push({
        rule: 'currency-format',
        severity: 'medium',
        message: `Amount ${input.currency.amount} ${input.currency.code} is not shown in a ${locale} format. Expected one of: ${candidates.slice(0, 3).join(', ')}.`,
      });
    }
  }

  return issues;
}

export function formatI18nIssues(issues: I18nIssue[], max = 12): string {
  const lines = issues.slice(0, max).map((issue) => `- [${issue.severity}] ${issue.rule}: ${issue.message}`);
  if (issues.length > max) lines.push(`- ...and ${issues.length - max} more issue(s)`);
  return lines.join('\n');
}
