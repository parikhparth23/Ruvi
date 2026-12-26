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

/** Smallest comfortable touch target in CSS pixels (48dp Android, 44pt iOS). */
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

/** Parse the XML from `uiautomator dump` into flat nodes. */
export function parseAndroidUiXml(xml: string): NativeNode[] {
  const nodes: NativeNode[] = [];
  const nodeRe = /<node\b([^>]*?)\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml))) {
    const attrs: Record<string, string> = {};
    const attrRe = /([\w:-]+)="([^"]*)"/g;
    let a: RegExpExecArray | null;
    while ((a = attrRe.exec(m[1]))) attrs[a[1]] = a[2];
    if (attrs['visible-to-user'] === 'false') continue;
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
    const type = typeof o.type === 'string' ? o.type : '';
    const role = type.replace(/^XCUIElementType/i, '');
    const rect = (o.rect && typeof o.rect === 'object' ? o.rect : undefined) as Record<string, unknown> | undefined;
    const bounds =
      rect && [rect.x, rect.y, rect.width, rect.height].every((n) => typeof n === 'number' && Number.isFinite(n))
        ? { x: Number(rect.x), y: Number(rect.y), width: Number(rect.width), height: Number(rect.height) }
        : undefined;
    if (role) {
      const label = [o.label, o.name, o.title].find((v) => typeof v === 'string' && v.trim()) as string | undefined;
      const text = typeof o.value === 'string' && o.value.trim() ? o.value : undefined;
      nodes.push({
        role,
        ...(label ? { label: label.trim() } : {}),
        ...(text ? { text } : {}),
        ...(typeof o.identifier === 'string' && o.identifier ? { id: o.identifier } : {}),
        clickable: !!o.enabled && (INTERACTIVE_IOS.has(role) || o.accessible === true || typeof o.hittable === 'boolean' ? true : false),
        image: /image/i.test(role),
        ...(bounds ? { bounds } : {}),
      });
    }
    // WebDriverAgent wraps the tree in a value field; children can be nested.
    for (const child of Object.values(o)) {
      if (child && typeof child === 'object') walk(child);
    }
  };
  walk(source);
  return nodes;
}

function push(out: A11yIssue[], rule: string, severity: A11ySeverity, message: string) {
  if (out.length < 200) out.push({ rule, severity, selector: '', message });
}

/** Check one native screen tree. */
export function auditNativeTree(platform: NativePlatform, nodes: NativeNode[]): A11yIssue[] {
  const out: A11yIssue[] = [];
  const interactive = platform === 'android' ? INTERACTIVE_ANDROID : INTERACTIVE_IOS;
  const min = MIN_TARGET[platform];
  const idCounts = new Map<string, number>();
  const labelCounts = new Map<string, number>();
  const boundsCounts = new Map<string, number>();

  for (const node of nodes) {
    if (node.id) idCounts.set(node.id, (idCounts.get(node.id) ?? 0) + 1);
  }

  for (const node of nodes) {
    const label = (node.label ?? '').trim();
    const text = (node.text ?? '').trim();
    const name = label || text;
    const isControl = interactive.has(node.role);
    if (isControl && !name) {
      push(out, 'control-label', 'high', `${node.role} has no accessibility label or text${node.id ? ` (${node.id})` : ''}.`);
    }
    if (node.image && !name && (node.clickable || isControl)) {
      push(out, 'image-alt', 'high', `${node.role} has no accessibility label (content description)${node.id ? ` (${node.id})` : ''}.`);
    }
    if (platform === 'android' && EDITABLE_ANDROID.has(node.role) && label) {
      push(
        out,
        'editable-content-desc',
        'medium',
        `${node.role} uses a content description "${label.slice(0, 24)}" as its label. Give the field a separate text label instead.`,
      );
    }
    if (label && text && label.toLowerCase() === text.toLowerCase()) {
      push(out, 'redundant-description', 'medium', `${node.role} has the same text and label ("${text.slice(0, 24)}"). Set only one.`);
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
      const tooSmall =
        (isControl || node.clickable || node.image) && (node.bounds.width < min || node.bounds.height < min);
      if (tooSmall) {
        push(
          out,
          'touch-target',
          'low',
          `${node.role}${name ? ` "${name.slice(0, 24)}"` : ''} is ${Math.round(node.bounds.width)}x${Math.round(node.bounds.height)} px; aim for at least ${min}x${min} px.`,
        );
      }
    }
    if (platform === 'android' && node.id && (idCounts.get(node.id) ?? 0) > 1 && node === nodes.find((n) => n.id === node.id)) {
      push(out, 'duplicate-id', 'medium', `The id "${node.id}" is used ${idCounts.get(node.id)} times.`);
    }
  }
  for (const [name, count] of labelCounts) {
    if (count > 1) {
      push(out, 'duplicate-label', 'low', `The label "${name.slice(0, 24)}" is used by ${count} controls. Give each control a different label.`);
    }
  }
  for (const [key, count] of boundsCounts) {
    if (count > 1) {
      push(out, 'duplicate-bounds', 'medium', `${count} clickable controls have the same area (${key}). Make sure each one can be tapped.`);
    }
  }
  return out.slice(0, 200);
}

/** Keep only the rules the user asked for. Unknown names were already rejected at parse time. */
export function filterNativeIssues(issues: A11yIssue[], rules?: string[]): A11yIssue[] {
  if (!rules || rules.length === 0) return issues;
  const allowed = new Set(rules.map((r) => r.toLowerCase()));
  return issues.filter((issue) => allowed.has(issue.rule));
}
