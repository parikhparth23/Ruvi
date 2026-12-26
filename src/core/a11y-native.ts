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

const INTERACTIVE_ANDROID = new Set([
  'Button', 'ImageButton', 'CheckBox', 'Switch', 'EditText', 'AutoCompleteTextView', 'MultiAutoCompleteTextView',
  'RadioButton', 'ToggleButton', 'Chip',
]);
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

/** Visible text and labels from a native tree, joined for text checks. */
export function nativeTreeText(nodes: NativeNode[]): string {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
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
