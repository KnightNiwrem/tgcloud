import { Bot, InputFile as GrammyInputFile, type BotConfig, type Context, type StorageAdapter, type Transformer } from 'grammy';
import type { Update } from '@grammyjs/types';
import type { UpdatePayload, UpdateType } from './index.js';
import { api, BotApiError, InputFile, db, kv, type StoreValue } from 'sdk';
import { eq, type Column, type Table } from 'sdk/db';

/**
 * Routes every grammY API call through the platform's `sdk.api` instead of
 * HTTP. Platform errors become grammY's `GrammyError`, as with a real request.
 */
export const tgcloudTransformer: Transformer = async (_prev, method, payload) => {
  try {
    const call = (api as unknown as Record<string, (params: unknown) => Promise<unknown>>)[method];
    const result = await call(await convertFiles(payload));
    return { ok: true, result } as never;
  } catch (e) {
    if (e instanceof BotApiError) {
      return { ok: false, error_code: e.code, description: e.description, parameters: e.parameters ?? {} };
    }
    throw e;
  }
};

/** Replaces grammY `InputFile`s (at any depth) with the platform's. */
async function convertFiles(value: unknown): Promise<unknown> {
  if (value instanceof GrammyInputFile) return toSdkFile(value);
  if (Array.isArray(value)) return Promise.all(value.map(convertFiles));
  if (value && typeof value === 'object' && !ArrayBuffer.isView(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = await convertFiles(v);
    return out;
  }
  return value;
}

async function toSdkFile(file: GrammyInputFile): Promise<InputFile | string> {
  const data = (file as unknown as { fileData: unknown }).fileData;
  const name = file.filename ?? 'file';
  if (data instanceof Uint8Array) return new InputFile(data, name);
  if (typeof data === 'string') {
    throw new Error(`InputFile('${data}'): file paths are not supported, there is no filesystem. Pass bytes instead.`);
  }
  if (data && typeof data === 'object') {
    // URL or { url }: send the link, Telegram downloads it. `URL` may not exist as a global.
    if ('href' in data) return String(data.href);
    if ('url' in data) return String(data.url);
    if ('arrayBuffer' in data && typeof data.arrayBuffer === 'function') {
      return new InputFile(new Uint8Array(await data.arrayBuffer()), name);
    }
    if (Symbol.asyncIterator in data || Symbol.iterator in data) {
      const chunks: Uint8Array[] = [];
      for await (const chunk of data as AsyncIterable<Uint8Array>) chunks.push(chunk);
      const bytes = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
      let offset = 0;
      for (const c of chunks) {
        bytes.set(c, offset);
        offset += c.length;
      }
      return new InputFile(bytes, name);
    }
  }
  throw new Error('InputFile: unsupported data source');
}

/**
 * Creates a grammY `Bot` wired to the platform. No token is needed: calls go
 * through `sdk.api`. Pass `botInfo` (the result of `getMe`) to skip the
 * `getMe` call grammY otherwise makes once per cold start.
 */
export function createBot<C extends Context = Context>(config?: BotConfig<C>): Bot<C> {
  // grammY reads the global `fetch` when it builds its client. The transformer
  // means it is never called; this stub only keeps construction working.
  const fetch = () => {
    throw new Error('grammY HTTP is disabled on tgcloud; API calls go through sdk.api');
  };
  const bot = new Bot<C>('tgcloud', { ...config, client: { ...config?.client, fetch: fetch as never } });
  bot.api.config.use(tgcloudTransformer);
  return bot;
}

/**
 * Turns a bot into a platform handler. Export it from every
 * `src/handlers/<type>.ts` the bot should receive, naming that type:
 *
 * ```ts
 * // src/handlers/message.ts
 * import { toHandler } from '@grammyjs/tgcloud/grammy';
 * import { bot } from '../lib/bot.js';
 * export default toHandler(bot, 'message');
 * ```
 *
 * The type rebuilds the update when only a payload is given, as in
 * `npx tgcloud run handlers/message '{ chat: { id: 1 }, text: "/start" }'`.
 *
 * Errors follow grammY: without `bot.catch`, they are logged and rethrown.
 */
export function toHandler<C extends Context, T extends UpdateType>(bot: Bot<C>, type: T) {
  return async (payload: UpdatePayload<T>, ctx: { update?: Update }): Promise<void> => {
    if (!bot.isInited()) await bot.init();
    await bot.handleUpdate(ctx.update ?? ({ update_id: 0, [type]: payload } as Update));
  };
}

/** Shape of the table `dbStorage` needs. Declare it in `src/schema.ts`. */
export type SessionTable = Table<string, {
  key: Column<string, true, boolean>;
  value: Column<unknown, true, boolean>;
}>;

/**
 * grammY session storage in the bot's database. Declare and export the table
 * in `src/schema.ts`, run `tgcloud migrate`, then:
 *
 * ```ts
 * // src/schema.ts
 * export const sessions = table('sessions', {
 *   key: text().primaryKey(),
 *   value: json().notNull(),
 * });
 * // bot code
 * bot.use(session({ initial: () => ({ count: 0 }), storage: dbStorage(sessions) }));
 * ```
 */
export function dbStorage<T>(table: SessionTable): StorageAdapter<T> {
  return {
    async read(key) {
      const row = await db.select({ value: table.value }).from(table).where(eq(table.key, key)).get();
      return (row?.value ?? undefined) as T | undefined;
    },
    async write(key, value) {
      await db.insert(table).values({ key, value }).onConflictDoUpdate({ target: table.key, set: { value } });
    },
    async delete(key) {
      await db.delete(table).where(eq(table.key, key));
    },
  };
}

export interface KvStorageOptions {
  /**
   * Key prefix prepended to every session key. Default: `'session:'`.
   * Final keys (`prefix + key`) must be 1–128 characters from `A–Z a–z 0–9 _ - . : /`.
   * Note that grammY's own `session({ prefix })` is applied before the adapter receives `key`.
   */
  prefix?: string;
  /**
   * Optional session lifetime in whole seconds (1–2,592,000 / 30 days), refreshed on every write.
   * Omit to keep sessions until deleted.
   */
  ttl?: number;
  /**
   * Read the latest stored value on every `read()`. Consistent reads are rate-limited;
   * enable for multi-step conversations that depend on the previous update's writes.
   * Default: `false`. Note: neither setting makes concurrent read-modify-write updates atomic.
   */
  consistent?: boolean;
}

type UnsupportedSessionValue =
  | Function
  | Date
  | bigint
  | symbol
  | ArrayBuffer
  | ArrayBufferView
  | ReadonlyMap<unknown, unknown>
  | ReadonlySet<unknown>;

type RoundTrippableNested<T> =
  T extends UnsupportedSessionValue ? never :
  T extends StoreValue | null ? T :
  T extends readonly unknown[] ? { [K in keyof T]: RoundTrippableNested<T[K]> } :
  T extends object ? { [K in keyof T]: RoundTrippableNested<T[K]> | undefined } :
  never;

type RoundTrippable<T> =
  T extends null | undefined | UnsupportedSessionValue ? never :
  T extends StoreValue ? T :
  T extends readonly unknown[] ? { [K in keyof T]: RoundTrippableNested<T[K]> } :
  T extends object ? { [K in keyof T]: RoundTrippableNested<T[K]> | undefined } :
  never;

/**
 * grammY session storage backed by the platform's persistent `kv` store — no
 * database table or migration needed. `T` must describe JSON-round-trippable
 * data up to 64 KB (no top-level `null`/`undefined`, `Date`, `bigint`, binary
 * buffers, `Map`, or `Set`).
 *
 * ```ts
 * import { session, type Context, type SessionFlavor } from 'grammy';
 * import { createBot, kvStorage } from '@grammyjs/tgcloud/grammy';
 *
 * const bot = createBot<Context & SessionFlavor<{ step: number }>>();
 * bot.use(session({
 *   initial: () => ({ step: 0 }),
 *   storage: kvStorage({ consistent: true }),
 * }));
 * ```
 */
export function kvStorage<T extends string | number | boolean | object = StoreValue>(
  ...args: [T] extends [RoundTrippable<T>] ? [options?: KvStorageOptions] : [never]
): StorageAdapter<T> {
  const [options] = args as [KvStorageOptions?];
  const prefix = options?.prefix ?? 'session:';
  const readOpts = options?.consistent ? { consistent: true } : undefined;
  const writeOpts = options?.ttl !== undefined ? { ttl: options.ttl } : undefined;
  return {
    async read(key) {
      const value = readOpts ? await kv.get(prefix + key, readOpts) : await kv.get(prefix + key);
      return (value ?? undefined) as T | undefined;
    },
    async write(key, value) {
      if (writeOpts) await kv.set(prefix + key, value as never, writeOpts);
      else await kv.set(prefix + key, value as never);
    },
    async delete(key) {
      await kv.delete(prefix + key);
    },
  };
}
