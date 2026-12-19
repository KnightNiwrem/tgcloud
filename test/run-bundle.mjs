// Runs a built tgcloud/ folder the way the platform would, with the web
// globals a bare V8 isolate may lack removed. Usage: node run-bundle.mjs <dir containing tgcloud/>
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2]);
const load = async (m) => (await import(pathToFileURL(path.join(root, 'tgcloud', `${m}.js`)).href)).default;
// Globals the platform lacks (probed 2026-10-11); it does have TextEncoder, TextDecoder and crypto.
for (const g of ['fetch', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'queueMicrotask', 'structuredClone',
  'URL', 'URLSearchParams', 'atob', 'btoa', 'AbortController', 'AbortSignal', 'Blob', 'FormData', 'Headers', 'Request',
  'Response', 'ReadableStream', 'Buffer', 'navigator']) delete globalThis[g];

const sdkRoot = await import(pathToFileURL(path.join(root, 'node_modules/sdk/index.js')).href);
const sdkCache = await import(pathToFileURL(path.join(root, 'node_modules/sdk/cache.js')).href);
const sdkKv = await import(pathToFileURL(path.join(root, 'node_modules/sdk/kv.js')).href);
const sdkTasks = await import(pathToFileURL(path.join(root, 'node_modules/sdk/tasks.js')).href);
const { calls } = sdkRoot;

// Root and submodule SDK exports must share exact identities.
assert.equal(sdkRoot.cache, sdkCache.cache);
assert.equal(sdkRoot.CacheError, sdkCache.CacheError);
assert.equal(sdkRoot.kv, sdkKv.kv);
assert.equal(sdkRoot.KvError, sdkKv.KvError);
assert.equal(sdkRoot.tasks, sdkTasks.tasks);
assert.equal(sdkRoot.TaskError, sdkTasks.TaskError);

const message = await load('handlers/message');
const callback = await load('handlers/callback_query');
const edited = await load('handlers/edited_message');
const getProfile = await load('endpoints/getProfile');
const sendReminder = await load('tasks/sendReminder');

const chat = { id: 5, type: 'private', first_name: 'U' };
const from = { id: 5, is_bot: false, first_name: 'U' };
const cmd = (text) => ({ message_id: 1, date: 0, chat, from, text, entities: [{ type: 'bot_command', offset: 0, length: text.length }] });
const update = (update_id, field, value) => [value, { update: { update_id, [field]: value } }];

await message(...update(1, 'message', cmd('/start')));
await message(...update(2, 'message', { message_id: 2, date: 0, chat, from, text: 'hi' }));
await message(...update(3, 'message', cmd('/file')));
await assert.rejects(callback(...update(4, 'callback_query', { id: 'q', from, chat_instance: 'c', data: 'ping' })),
  (e) => e.message.startsWith('GrammyError') && e.error.error_code === 400);
await edited(...update(5, 'edited_message', { message_id: 3, date: 0, chat, from, text: 'x' }));
// Payload only, no ctx.update — how `tgcloud run handlers/message '{…}'` calls it.
await message({ message_id: 4, date: 0, chat, from, text: 'bare' }, {});
// `/remind` exercises grammY kvStorage sessions + tasks.enqueue from sdk/tasks.
await message(...update(6, 'message', cmd('/remind')));
await message(...update(7, 'message', cmd('/remind')));

assert.deepEqual(
  calls.map((c) => c[0]),
  ['getMe', 'sendMessage', 'sendMessage', 'sendDocument', 'answerCallbackQuery', 'sendMessage', 'sendMessage', 'sendMessage', 'sendMessage'],
);
assert.equal(calls[1][1].text, 'Hi, I am @test_bot');
assert.equal(calls[2][1].text, 'echo: hi');
assert.equal(calls[3][1].document.name, 'a.txt');
assert.deepEqual([...calls[3][1].document.bytes], [104, 105]);
assert.equal(calls[5][1].text, 'edited #5');
assert.equal(calls[6][1].text, 'echo: bare');
assert.equal(calls[7][1].text, 'reminded #1');
assert.equal(calls[8][1].text, 'reminded #2');

assert.deepEqual(sdkTasks.enqueued, [
  { name: 'sendReminder', input: { chatId: 5, text: 'Stretch!' }, options: { delay: 60 } },
  { name: 'sendReminder', input: { chatId: 5, text: 'Stretch!' }, options: { delay: 60 } },
]);

// Verify kvStorage session options reached sdk.kv.
assert.ok(sdkKv.kvOps.some(([op, key, opts]) => op === 'get' && key === 'session:5' && opts?.consistent === true));
assert.ok(sdkKv.kvOps.some(([op, key, , opts]) => op === 'set' && key === 'session:5' && opts?.ttl === 3600));

// Run built task: ordinary invocation + scheduled invocation.
await sendReminder(
  { chatId: 9, text: 'Stand up' },
  { task: { name: 'sendReminder', enqueued_at: 100, run_at: 160 } },
);
await sendReminder(
  { chatId: 9, text: 'Morning digest' },
  { task: { name: 'sendReminder', enqueued_at: 200, run_at: 200, schedule: { name: 'daily', time: 200 } } },
);
assert.equal(calls[9][1].text, 'sendReminder: Stand up');
assert.equal(calls[10][1].text, 'sendReminder: [daily] Morning digest');

// Cache and KV keep separate key spaces.
assert.equal(await sdkCache.cache.get('shared:key'), 'from-cache');
assert.equal(await sdkKv.kv.get('shared:key'), 'from-kv');

// Direct kvStorage adapter checks (loaded from the built vendor module).
const { kvStorage } = await import(pathToFileURL(path.join(root, 'tgcloud/lib/vendor/grammyjs/tgcloud/grammy.js')).href);
const defaultStore = kvStorage();
assert.equal(await defaultStore.read('missing'), undefined);
assert.deepEqual(sdkKv.kvOps.at(-1), ['get', 'session:missing', undefined]);
for (const falsy of [false, 0, '']) {
  await defaultStore.write('falsy', falsy);
  assert.strictEqual(await defaultStore.read('falsy'), falsy);
}
await defaultStore.delete('falsy');
assert.equal(await defaultStore.read('falsy'), undefined);

const customStore = kvStorage({ prefix: 'custom:', ttl: 120, consistent: true });
await customStore.write('k', { step: 2 });
const snap = await customStore.read('k');
assert.deepEqual(snap, { step: 2 });
// Mutating the read object must not mutate stored state (verifies mock snapshotting).
snap.step = 999;
assert.deepEqual(await customStore.read('k'), { step: 2 });
assert.deepEqual(sdkKv.kvOps.at(-3), ['set', 'custom:k', { step: 2 }, { ttl: 120 }]);
assert.deepEqual(sdkKv.kvOps.at(-1), ['get', 'custom:k', { consistent: true }]);

// Empty prefix and omitted TTL.
const bareStore = kvStorage({ prefix: '' });
await bareStore.write('bareKey', { ok: true });
assert.deepEqual(sdkKv.kvOps.at(-1), ['set', 'bareKey', { ok: true }, undefined]);
assert.deepEqual(await bareStore.read('bareKey'), { ok: true });
assert.deepEqual(sdkKv.kvOps.at(-1), ['get', 'bareKey', undefined]);

// Read, write, and delete errors all propagate.
sdkKv.setKvError(new sdkKv.KvError('RATE_LIMITED', 'Too many reads', { retry_after: 5 }));
await assert.rejects(customStore.read('k'), (e) => e instanceof sdkKv.KvError && e.type === 'RATE_LIMITED');
sdkKv.setKvError(new sdkKv.KvError('LIMIT_EXCEEDED', 'Storage full', { limit: 'kv_storage' }));
await assert.rejects(customStore.write('k', { step: 3 }), (e) => e instanceof sdkKv.KvError && e.type === 'LIMIT_EXCEEDED');
sdkKv.setKvError(new sdkKv.KvError('UNAVAILABLE', 'Store unavailable'));
await assert.rejects(customStore.delete('k'), (e) => e instanceof sdkKv.KvError && e.type === 'UNAVAILABLE');

// Mock BigInt counter & CAS fidelity (including incr -> CAS and NOT_A_NUMBER on strings).
const bigVal = 10n ** 18n;
await sdkKv.kv.set('big:vol', bigVal);
assert.equal(await sdkKv.kv.incr('big:vol', 5, { bigint: true }), bigVal + 5n);
assert.deepEqual(await sdkKv.kv.compareAndSwap('big:vol', bigVal + 5n, bigVal + 10n, { bigint: true }), {
  ok: true,
  value: bigVal + 10n,
});
const n = await sdkKv.kv.incr('counter:cas');
assert.deepEqual(await sdkKv.kv.compareAndSwap('counter:cas', n, 2), { ok: true, value: 2 });
await sdkKv.kv.set('not:num', '5');
await assert.rejects(sdkKv.kv.incr('not:num'), (e) => e instanceof sdkKv.KvError && e.type === 'NOT_A_NUMBER');

assert.deepEqual(await getProfile({ lang: 'en' }, { initData: { user: { id: 1, first_name: 'Ann' } } }), { hello: 'Ann/en' });
await assert.rejects(getProfile({ lang: 'en' }, { initData: {} }), (e) => e.parameters.code === 'NO_USER');
console.log('OK');
