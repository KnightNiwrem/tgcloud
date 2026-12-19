// Type-level checks for sdk cache & kv typings; never built or run.
import { cache as rootCache, kv as rootKv, CacheError as RootCacheError, KvError as RootKvError } from 'sdk';
import { cache, CacheError, type StoreValue } from 'sdk/cache';
import { kv, KvError } from 'sdk/kv';

type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
const assertType = <T extends true>() => {};

interface Cart {
  items: string[];
  note?: string;
  discount: number | null;
}

export async function checkStores(dynamicFlag: boolean) {
  // Default reads preserve StoreValue | null and feed back into writes without casting.
  const raw = await kv.get('k');
  assertType<Equals<typeof raw, StoreValue | null>>();
  if (raw !== null) await cache.set('k', raw, { ttl: 60 });

  // Generic reads and BigInt reads.
  const cart = await kv.get<Cart>('cart', { consistent: true });
  assertType<Equals<typeof cart, Cart | null>>();
  const num = await kv.get<number>('counter');
  assertType<Equals<typeof num, number | null>>();
  const big = await kv.get<number>('counter', { bigint: true });
  assertType<Equals<typeof big, number | bigint | null>>();
  const dynBig = await kv.get<number>('counter', { bigint: dynamicFlag });
  assertType<Equals<typeof dynBig, number | bigint | null>>();

  // Readonly key arrays and getMany.
  const keys = ['a', 'b'] as const;
  const many = await rootKv.getMany<Cart>(keys, { consistent: true });
  assertType<Equals<typeof many, (Cart | null)[]>>();
  const manyCache = await rootCache.getMany<number>(keys, { bigint: true });
  assertType<Equals<typeof manyCache, (number | bigint | null)[]>>();

  // Interface-based writes, nested null, Date, optional properties, top-level BigInt.
  const okCart: Cart = { items: ['a'], discount: null };
  const written = await kv.set('cart', okCart, { ttl: 300 });
  assertType<Equals<typeof written, boolean>>();
  await cache.add('date', new Date(), { ttl: 10 });
  await cache.replace('nested', { at: new Date(), empty: null, maybe: undefined, arr: [1, null] });
  await kv.set('big', 10n ** 18n);
  const deleted = await kv.delete('big');
  assertType<Equals<typeof deleted, boolean>>();

  // Counters: default non-null number, create: false nullable, bigint precision, dynamic flags.
  const created = await kv.incr('c');
  assertType<Equals<typeof created, number>>();
  const createdBig = await kv.incr('c', 2, { ttl: 60, bigint: true });
  assertType<Equals<typeof createdBig, number | bigint>>();
  const existing = await kv.incr('c', 1, { create: false });
  assertType<Equals<typeof existing, number | null>>();
  const existingBig = await kv.incr('c', -1, { create: false, bigint: true });
  assertType<Equals<typeof existingBig, number | bigint | null>>();
  const dynCreate = await kv.incr('c', 1, { create: dynamicFlag });
  assertType<Equals<typeof dynCreate, number | null>>();
  const dec = await cache.decr('c');
  assertType<Equals<typeof dec, number | null>>();
  const decBig = await cache.decr('c', 1, { bigint: true });
  assertType<Equals<typeof decBig, number | bigint | null>>();

  // CAS retry loop from a nullable read (no cast needed).
  let cur = await kv.get<Cart>('cart');
  for (let i = 0; i < 3; i++) {
    const next: Cart = { items: [...(cur?.items ?? []), 'x'], discount: null };
    const res = await kv.compareAndSwap('cart', cur, next);
    if (res.ok) {
      assertType<Equals<typeof res.value, Cart>>();
      break;
    }
    assertType<Equals<typeof res.value, Cart | null>>();
    cur = res.value;
  }

  // CAS insert-if-absent (null expected).
  const inserted = await kv.compareAndSwap('cart', null, okCart);
  if (inserted.ok) assertType<Equals<typeof inserted.value, Cart>>();
  else assertType<Equals<typeof inserted.value, Cart | null>>();

  // CAS heterogeneous schema change widens failure value.
  const changed = await kv.compareAndSwap('k', 'old', okCart);
  if (!changed.ok) assertType<Equals<typeof changed.value, StoreValue | null>>();

  // CAS with BigInt.
  const swappedBig = await kv.compareAndSwap('big', 1n, 2n, { bigint: true });
  if (swappedBig.ok) assertType<Equals<typeof swappedBig.value, number | bigint>>();

  // Unannotated read -> CAS must compile without TS2589 recursion errors.
  const unannotated = await kv.get('key');
  const unannotatedRes = await kv.compareAndSwap('key', unannotated, 1);
  if (!unannotatedRes.ok) assertType<Equals<typeof unannotatedRes.value, StoreValue | null>>();

  // Explicitly typed string-union retry loop preserves the union on failure (inferred and explicit generic).
  type State = 'pending' | 'done';
  let state = await kv.get<State>('state');
  for (let i = 0; i < 2; i++) {
    const r = await kv.compareAndSwap('state', state, 'done');
    if (r.ok) break;
    assertType<Equals<typeof r.value, State | null>>();
    state = r.value;
  }
  const explicitUnion = await kv.compareAndSwap<State>('state', state, 'done');
  if (!explicitUnion.ok) {
    assertType<Equals<typeof explicitUnion.value, State | null>>();
    state = explicitUnion.value;
  }

  // CAS primitive literal widening on failure branch (existing value may be another literal).
  const flagRes = await kv.compareAndSwap('flag', null, false);
  if (flagRes.ok) assertType<Equals<typeof flagRes.value, false>>();
  else {
    assertType<Equals<typeof flagRes.value, boolean | null>>();
    if (flagRes.value === true) void flagRes.value;
  }
  const statusRes = await kv.compareAndSwap('status', 'pending', 'done');
  if (statusRes.ok) assertType<Equals<typeof statusRes.value, 'done'>>();
  else {
    assertType<Equals<typeof statusRes.value, string | null>>();
    if (statusRes.value === 'cancelled') void statusRes.value;
  }

  // CAS BigInt parity between type aliases and interfaces with numeric fields + retry loop.
  type AliasCounter = { n: number };
  interface InterfaceCounter { n: number }
  const aliasCas = await kv.compareAndSwap('a', { n: 1 } as AliasCounter, { n: 2 } as AliasCounter, { bigint: true });
  const ifaceCas = await kv.compareAndSwap('b', { n: 1 } as InterfaceCounter, { n: 2 } as InterfaceCounter, { bigint: true });
  if (aliasCas.ok && ifaceCas.ok) {
    assertType<Equals<typeof aliasCas.value.n, number>>();
    assertType<Equals<typeof ifaceCas.value.n, number>>();
  }
  let counterCur = await kv.get<InterfaceCounter>('b', { bigint: true });
  for (let i = 0; i < 2; i++) {
    const next: InterfaceCounter = { n: (counterCur?.n ?? 0) + 1 };
    const r = await kv.compareAndSwap('b', counterCur, next, { bigint: true });
    if (r.ok) break;
    counterCur = r.value;
  }

  // KV pagination with nullable cursors.
  let cursor: string | null = null;
  do {
    const page = await kv.list({ prefix: 'state:', limit: 1000, cursor });
    assertType<Equals<typeof page.keys, string[]>>();
    cursor = page.cursor;
  } while (cursor !== null);

  const ent = await kv.entries<number>({ prefix: 'n:', limit: 50, cursor: null, bigint: true });
  assertType<Equals<typeof ent.entries, [string, number | bigint][]>>();

  // Error narrowing through instanceof & open error type union.
  try {
    await kv.set('x', 1);
  } catch (e) {
    if (e instanceof KvError) {
      if (e.type === 'LIMIT_EXCEEDED') e.parameters?.limit;
      if (e.type === 'RATE_LIMITED') e.parameters?.retry_after?.toFixed();
      if (e.type === 'FUTURE_ERROR_CODE') e.description.toUpperCase();
    }
    if (e instanceof RootKvError || e instanceof CacheError || e instanceof RootCacheError) {
      e.description.toUpperCase();
    }
  }

  // ---- Negative checks ----

  // @ts-expect-error top-level null is forbidden
  await kv.set('x', null);
  // @ts-expect-error top-level undefined is forbidden
  await kv.set('x', undefined);
  // @ts-expect-error nested Uint8Array is forbidden
  await kv.set('x', { bytes: new Uint8Array(4) });
  // @ts-expect-error nested ArrayBuffer is forbidden
  await cache.set('x', { buf: new ArrayBuffer(4) });
  // @ts-expect-error nested Map is forbidden
  await kv.set('x', { m: new Map() });
  // @ts-expect-error nested Set is forbidden
  await kv.set('x', { s: new Set() });
  // @ts-expect-error nested function is forbidden
  await kv.set('x', { fn: () => 1 });
  // @ts-expect-error nested symbol is forbidden
  await kv.set('x', { sym: Symbol('x') });
  // @ts-expect-error nested bigint is forbidden
  await kv.set('x', { big: 1n });
  // @ts-expect-error create: false forbids ttl
  await kv.incr('c', 1, { create: false, ttl: 60 });
  // @ts-expect-error bigint delta is not allowed
  await kv.incr('c', 1n);
  // @ts-expect-error decr does not accept ttl
  await kv.decr('c', 1, { ttl: 60 });
  // @ts-expect-error decr does not accept create
  await kv.decr('c', 1, { create: true });
  // @ts-expect-error cache has no list()
  await cache.list();
  // @ts-expect-error cache has no entries()
  await cache.entries();
  // @ts-expect-error cache does not support consistent reads
  await cache.get('k', { consistent: true });
  // @ts-expect-error kv writes do not accept consistent
  await kv.set('k', 1, { consistent: true });
  // @ts-expect-error kv list does not accept consistent
  await kv.list({ consistent: true });
  // @ts-expect-error CAS replacement value cannot be null
  await kv.compareAndSwap('k', 1, null);
  // @ts-expect-error unknown write option
  await kv.set('k', 1, { expire: 60 });
}
