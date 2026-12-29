import type { A11yIssue, A11ySeverity } from './a11y.js';

/**
 * Accessibility checks for Android and iOS screen trees.
 * Android trees come from `adb shell uiautomator dump`; iOS trees come from
 * WebDriverAgent `/source?format=json`. These checks are deterministic and
 * need no model call.
 */

export type NativePlatform = 'android' | 'ios';

export interface NativeBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NativeNode {
  role: string;
  /** Accessibility label or content description. */
  label?: string;
  text?: string;
  id?: string;
  clickable?: boolean;
  image?: boolean;
  bounds?: NativeBounds;
}

export const NATIVE_A11Y_RULES = [
  'control-label',
  'image-alt',
  'touch-target',
  'duplicate-id',
  'duplicate-label',
  'duplicate-bounds',
  'redundant-description',
  'editable-content-desc',
] as const;

/** Android bounds are in physical pixels, converted to dp. WDA bounds are already in points. */
const MIN_TARGET: Record<NativePlatform, number> = { android: 48, ios: 44 };

const INTERACTIVE_ANDROID = new Set([
  'Button', 'ImageButton', 'CheckBox', 'Switch', 'EditText', 'AutoCompleteTextView', 'MultiAutoCompleteTextView',
  'RadioButton', 'ToggleButton', 'Chip',
]);
const EDITABLE_ANDROID = new Set(['EditText', 'AutoCompleteTextView', 'MultiAutoCompleteTextView']);
const INTERACTIVE_IOS = new Set([
  'Button', 'Link', 'TextField', 'SecureTextField', 'SearchField', 'Switch', 'Stepper', 'Slider', 'SegmentedControl',
  'TabBar', 'MenuItem', 'PickerWheel', 'Cell',
]);

function parseBounds(raw: string | undefined): NativeBounds | undefined {
  if (!raw) return undefined;
  const m = raw.match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
  if (!m) return undefined;
  const x = Number(m[1]);
  const y = Number(m[2]);
  const x2 = Number(m[3]);
  const y2 = Number(m[4]);
  if (![x, y, x2, y2].every(Number.isFinite)) return undefined;
  return { x, y, width: Math.max(0, x2 - x), height: Math.max(0, y2 - y) };
}

const XML_ENTITIES: Record<string, string> = { amp: '&', apos: "'", quot: '"', lt: '<', gt: '>' };

function decodeXml(value: string): string {
  return value.replace(/&(amp|apos|quot|lt|gt|#\d+|#x[\da-fA-F]+);/g, (raw, entity: string) => {
    if (entity[0] !== '#') return XML_ENTITIES[entity];
    const code = entity[1] === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : raw;
  });
}

/** Parse the XML from `uiautomator dump` into flat nodes. */
export function parseAndroidUiXml(xml: string): NativeNode[] {
  const nodes: NativeNode[] = [];
  let hiddenDepth = 0;
  const nodeRe = /<(\/?)node\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
  for (const [, closing, body] of xml.matchAll(nodeRe)) {
    if (closing) {
      if (hiddenDepth) hiddenDepth--;
      continue;
    }
    const attrs: Record<string, string> = {};
    const attrRe = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    for (const [, name, double, single] of body.matchAll(attrRe)) attrs[name] = decodeXml(double ?? single);
    if (hiddenDepth || attrs['visible-to-user'] === 'false') {
      if (!body.trimEnd().endsWith('/')) hiddenDepth++;
      continue;
    }
    const cls = (attrs.class || '').split('.').pop() ?? '';
    const clickable = attrs.clickable === 'true';
    nodes.push({
      role: cls,
      ...(attrs['content-desc'] ? { label: attrs['content-desc'] } : {}),
      ...(attrs.text ? { text: attrs.text } : {}),
      ...(attrs['resource-id'] ? { id: attrs['resource-id'] } : {}),
      clickable,
      image: /image/i.test(cls),
      ...(parseBounds(attrs.bounds) ? { bounds: parseBounds(attrs.bounds) } : {}),
    });
  }
  return nodes;
}

function wdaFlag(value: unknown): boolean | undefined {
  if (value === true || value === 1 || value === '1' || value === 'true') return true;
  if (value === false || value === 0 || value === '0' || value === 'false') return false;
  return undefined;
}

/** Flatten a WebDriverAgent `/source?format=json` tree into nodes. */
export function parseIosSource(source: unknown): NativeNode[] {
  const nodes: NativeNode[] = [];
  const walk = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (!value || typeof value !== 'object') return;
    const o = value as Record<string, unknown>;
    if (wdaFlag(o.visible ?? o.isVisible) === false) return;
    const type = typeof o.type === 'string' ? o.type : '';
    const role = type.replace(/^XCUIElementType/i, '');
    const rect = (o.rect && typeof o.rect === 'object' ? o.rect : undefined) as Record<string, unknown> | undefined;
    const bounds =
      rect && [rect.x, rect.y, rect.width, rect.height].every((n) => typeof n === 'number' && Number.isFinite(n))
        ? { x: Number(rect.x), y: Number(rect.y), width: Number(rect.width), height: Number(rect.height) }
        : undefined;
    if (role) {
      // WDA may return the automation identifier as the name of an unlabeled element.
      const id = o.identifier ?? o.rawIdentifier;
      const fallback = !('label' in o) && o.name !== id ? o.name : undefined;
      const label = [o.label, o.title, fallback].find((v) => typeof v === 'string' && v.trim()) as string | undefined;
      const text = typeof o.value === 'string' && o.value.trim() ? o.value : undefined;
      const enabled = wdaFlag(o.enabled ?? o.isEnabled) !== false;
      const image = /image/i.test(role);
      const accessibleImage = image && wdaFlag(o.accessible ?? o.isAccessible) === true;
      nodes.push({
        role,
        ...(label ? { label: label.trim() } : {}),
        ...(text ? { text } : {}),
        ...(typeof id === 'string' && id ? { id } : {}),
        clickable: enabled && (INTERACTIVE_IOS.has(role) || accessibleImage || wdaFlag(o.hittable ?? o.isHittable) === true),
        image,
        ...(bounds ? { bounds } : {}),
      });
    }
    // WebDriverAgent wraps the tree in a value field; children can be nested.
    if (!role) walk(o.value);
    walk(o.children);
  };
  walk(source);
  return nodes;
}

/** Check one native screen tree. */
export function auditNativeTree(platform: NativePlatform, nodes: NativeNode[], rules?: string[], androidDensityDpi = 160): A11yIssue[] {
  const out: A11yIssue[] = [];
  const allowed = rules && new Set(rules.map((rule) => rule.toLowerCase()));
  const push = (rule: string, severity: A11ySeverity, message: string) => {
    if (out.length < 200 && (!allowed || allowed.has(rule))) out.push({ rule, severity, selector: '', message });
  };
  const interactive = platform === 'android' ? INTERACTIVE_ANDROID : INTERACTIVE_IOS;
  const min = MIN_TARGET[platform];
  const scale = platform === 'android' ? androidDensityDpi / 160 : 1;
  const unit = platform === 'android' ? 'dp' : 'pt';
  const idCounts = new Map<string, number>();
  const labelCounts = new Map<string, number>();
  const boundsCounts = new Map<string, number>();

  for (const node of nodes) {
    if (node.id) idCounts.set(node.id, (idCounts.get(node.id) ?? 0) + 1);
  }

  for (const node of nodes) {
    const label = (node.label ?? '').trim();
    const text = (node.text ?? '').trim();
    const isControl = interactive.has(node.role);
    // A switch state or text field value is not an accessibility label.
    const name = platform === 'ios' && (isControl || node.image) ? label : label || text;
    if (isControl && !name) {
      push('control-label', 'high', `${node.role} has no accessibility label or text${node.id ? ` (${node.id})` : ''}.`);
    }
    if (node.image && !name && (node.clickable || isControl)) {
      push('image-alt', 'high', `${node.role} has no accessibility label (content description)${node.id ? ` (${node.id})` : ''}.`);
    }
    if (platform === 'android' && EDITABLE_ANDROID.has(node.role) && label) {
      push(
        'editable-content-desc',
        'medium',
        `${node.role} uses a content description "${label.slice(0, 24)}" as its label. Give the field a separate text label instead.`,
      );
    }
    // WebDriverAgent normally exposes a UILabel as StaticText with equal
    // label and value, including the text node nested inside a UIButton.
    const staticText = platform === 'ios' && node.role === 'StaticText';
    if (!staticText && label && text && label.toLowerCase() === text.toLowerCase()) {
      push('redundant-description', 'medium', `${node.role} has the same text and label ("${text.slice(0, 24)}"). Set only one.`);
    }
    if ((isControl || node.clickable) && name) {
      labelCounts.set(name, (labelCounts.get(name) ?? 0) + 1);
    }
    if (node.clickable && node.bounds && node.bounds.width > 0 && node.bounds.height > 0) {
      const b = node.bounds;
      const key = `${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.width)},${Math.round(b.height)}`;
      boundsCounts.set(key, (boundsCounts.get(key) ?? 0) + 1);
    }
    if (node.bounds && node.bounds.width > 0 && node.bounds.height > 0) {
      const width = node.bounds.width / scale;
      const height = node.bounds.height / scale;
      if ((isControl || node.clickable) && (width < min || height < min)) {
        push(
          'touch-target',
          'low',
          `${node.role}${name ? ` "${name.slice(0, 24)}"` : ''} is ${Number(width.toFixed(2))}x${Number(height.toFixed(2))} ${unit}. Aim for at least ${min}x${min} ${unit}.`,
        );
      }
    }
    if (platform === 'android' && node.id && (idCounts.get(node.id) ?? 0) > 1) {
      push('duplicate-id', 'medium', `The id "${node.id}" is used ${idCounts.get(node.id)} times.`);
      idCounts.delete(node.id);
    }
  }
  for (const [name, count] of labelCounts) {
    if (count > 1) {
      push('duplicate-label', 'low', `The label "${name.slice(0, 24)}" is used by ${count} controls. Give each control a different label.`);
    }
  }
  for (const [key, count] of boundsCounts) {
    if (count > 1) {
      push('duplicate-bounds', 'medium', `${count} clickable controls have the same area (${key}). Make sure each one can be tapped.`);
    }
  }
  return out;
}

/** Keep only the rules the user asked for. Unknown names were already rejected at parse time. */
export function filterNativeIssues(issues: A11yIssue[], rules?: string[]): A11yIssue[] {
  if (!rules) return issues;
  const allowed = new Set(rules.map((r) => r.toLowerCase()));
  return issues.filter((issue) => allowed.has(issue.rule));
}

/** Visible text and labels from a native tree, joined for text checks. */
export function nativeTreeText(nodes: NativeNode[]): string {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    if (node.role === 'Application') continue; // The WDA app name is not a screen label.
    for (const value of [node.text, node.label]) {
      const clean = (value ?? '').replace(/\s+/g, ' ').trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
  }
  return out.join(' ');
}
