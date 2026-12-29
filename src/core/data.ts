import fs from 'node:fs';
import path from 'node:path';

/**
 * Fake test data: local, offline, deterministic for a given seed.
 * `ruvi data` writes .ruvi/data.json; loadSpec merges its flat `vars` into
 * every test, so steps can use {{user1.email}}, {{order1.id}}, {{product1.sku}}.
 */

export interface FakeUser {
  name: string;
  firstName: string;
  lastName: string;
  email: string;
  password: string;
}

export interface FakeProduct {
  name: string;
  sku: string;
  price: number;
  currency: string;
}

export interface FakeOrder {
  id: string;
  userId: number;
  userName: string;
  email: string;
  product: string;
  sku: string;
  quantity: number;
  total: number;
  currency: string;
  status: string;
  createdAt: string;
}

export interface FakeData {
  seed: number;
  generatedAt: string;
  users: FakeUser[];
  products: FakeProduct[];
  orders: FakeOrder[];
}

export interface GenerateDataOptions {
  users?: number;
  orders?: number;
  products?: number;
  seed?: number;
  currency?: string;
}

const FIRST_NAMES = [
  'Ada', 'Liam', 'Mina', 'Noah', 'Priya', 'Sofia', 'Kenji', 'Elena', 'Omar', 'Lena',
  'Diego', 'Ava', 'Hugo', 'Nora', 'Tariq', 'Yuki', 'Mila', 'Felix', 'Aisha', 'Jonas',
];
const LAST_NAMES = [
  'Lovelace', 'Turing', 'Patel', 'Garcia', 'Kowalski', 'Tanaka', 'Okafor', 'Novak', 'Silva', 'Kim',
  'Muller', 'Dubois', 'Rossi', 'Haddad', 'Larsen', 'Chen', 'Ali', 'Fischer', 'Sato', 'Moreau',
];
const ADJECTIVES = ['Trail', 'Alpine', 'Metro', 'Dune', 'Harbor', 'Forest', 'Nova', 'Pixel', 'Cloud', 'Stone'];
const NOUNS = ['Backpack', 'Headphones', 'Keyboard', 'Lamp', 'Bottle', 'Desk', 'Chair', 'Mouse', 'Jacket', 'Notebook'];
const ORDER_STATUS = ['NEW', 'PAID', 'PACKED', 'SHIPPED'];

/** Small seeded random number generator (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rand: () => number, list: T[]): T {
  return list[Math.floor(rand() * list.length)];
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '');
}

export function generateFakeData(opts: GenerateDataOptions = {}): FakeData {
  const seed = opts.seed ?? Date.now() % 1_000_000;
  const userCount = opts.users ?? 1;
  const productCount = opts.products ?? 1;
  const orderCount = opts.orders ?? 1;
  const currency = (opts.currency ?? 'USD').toUpperCase();
  const rand = rng(seed);
  // Fixture timestamps must be reproducible even when the data is regenerated later.
  const referenceDate = Date.UTC(2025, 0, 1);

  const users: FakeUser[] = [];
  for (let i = 1; i <= userCount; i++) {
    const firstName = pick(rand, FIRST_NAMES);
    const lastName = pick(rand, LAST_NAMES);
    const suffix = Math.floor(rand() * 9000 + 1000);
    users.push({
      name: `${firstName} ${lastName}`,
      firstName,
      lastName,
      email: `${slug(firstName)}.${slug(lastName)}${i}${suffix}@example.test`,
      password: `Test-${Math.floor(rand() * 1e8).toString(36)}-${i}!`,
    });
  }

  const products: FakeProduct[] = [];
  for (let i = 1; i <= productCount; i++) {
    const price = Math.round((5 + rand() * 195) * 100) / 100;
    products.push({
      name: `${pick(rand, ADJECTIVES)} ${pick(rand, NOUNS)} ${i}`,
      sku: `SKU-${seed % 1000}-${String(i).padStart(3, '0')}`,
      price,
      currency,
    });
  }

  const orders: FakeOrder[] = [];
  for (let i = 1; i <= orderCount; i++) {
    const user = users[(i - 1) % Math.max(1, users.length)];
    const product = products[(i - 1) % Math.max(1, products.length)];
    const quantity = 1 + Math.floor(rand() * 3);
    orders.push({
      id: `ORD-${seed % 1000}-${String(i).padStart(4, '0')}`,
      userId: ((i - 1) % Math.max(1, users.length)) + 1,
      userName: user?.name ?? '',
      email: user?.email ?? '',
      product: product?.name ?? '',
      sku: product?.sku ?? '',
      quantity,
      total: Math.round((product?.price ?? 0) * quantity * 100) / 100,
      currency,
      status: pick(rand, ORDER_STATUS),
      createdAt: new Date(referenceDate - Math.floor(rand() * 30) * 86_400_000).toISOString(),
    });
  }

  return { seed, generatedAt: new Date().toISOString(), users, products, orders };
}

/** Flat {{name}} variables for steps: user1.email, product1.price, order1.id, and totals. */
export function flattenData(data: FakeData): Record<string, string> {
  const vars: Record<string, string> = {
    'data.seed': String(data.seed),
  };
  data.users.forEach((u, i) => {
    const k = `user${i + 1}`;
    vars[`${k}.name`] = u.name;
    vars[`${k}.firstName`] = u.firstName;
    vars[`${k}.lastName`] = u.lastName;
    vars[`${k}.email`] = u.email;
    vars[`${k}.password`] = u.password;
  });
  data.products.forEach((p, i) => {
    const k = `product${i + 1}`;
    vars[`${k}.name`] = p.name;
    vars[`${k}.sku`] = p.sku;
    vars[`${k}.price`] = String(p.price);
    vars[`${k}.currency`] = p.currency;
  });
  data.orders.forEach((o, i) => {
    const k = `order${i + 1}`;
    vars[`${k}.id`] = o.id;
    vars[`${k}.userId`] = String(o.userId);
    vars[`${k}.userName`] = o.userName;
    vars[`${k}.email`] = o.email;
    vars[`${k}.product`] = o.product;
    vars[`${k}.sku`] = o.sku;
    vars[`${k}.quantity`] = String(o.quantity);
    vars[`${k}.total`] = String(o.total);
    vars[`${k}.currency`] = o.currency;
    vars[`${k}.status`] = o.status;
    vars[`${k}.createdAt`] = o.createdAt;
  });
  vars['data.users'] = String(data.users.length);
  vars['data.products'] = String(data.products.length);
  vars['data.orders'] = String(data.orders.length);
  return vars;
}

export function dataFile(cwd = process.cwd()): string {
  return path.join(cwd, '.ruvi', 'data.json');
}

export interface SavedData extends FakeData {
  vars: Record<string, string>;
}

export function writeData(file: string, data: FakeData): SavedData {
  const saved: SavedData = { ...data, vars: flattenData(data) };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(saved, null, 2));
  return saved;
}

/** Flat vars from .ruvi/data.json, or an empty object when the file is missing or invalid. */
export function loadDataVars(cwd = process.cwd()): Record<string, string> {
  try {
    const file = dataFile(cwd);
    if (!fs.existsSync(file)) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { vars?: unknown };
    if (!parsed || typeof parsed !== 'object' || !parsed.vars || typeof parsed.vars !== 'object') return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed.vars as Record<string, unknown>)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = String(v);
    }
    return out;
  } catch {
    // broken data must not stop a run
    return {};
  }
}
