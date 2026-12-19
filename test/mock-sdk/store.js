// Shared in-memory store mock factory with JSON snapshotting and BigInt counter/CAS support.
const snapshot = (value) => (typeof value === 'bigint' ? value : JSON.parse(JSON.stringify(value)));
const isWholeNumber = (value) => typeof value === 'bigint' || (typeof value === 'number' && Number.isInteger(value));
const encodeKey = (value) => (isWholeNumber(value) ? `int:${BigInt(value)}` : `json:${JSON.stringify(value)}`);
const formatCounter = (n, bigint) => {
  if (!bigint) return Number(n);
  return n >= BigInt(Number.MIN_SAFE_INTEGER) && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n;
};

export function createStoreMock({ withListing = false, ErrorClass = Error } = {}) {
  const data = new Map();
  const ops = [];
  let nextError = null;
  const setError = (err) => { nextError = err; };
  const maybeThrow = () => {
    if (nextError) {
      const err = nextError;
      nextError = null;
      throw err;
    }
  };

  const read = (key, options) => {
    if (!data.has(key)) return null;
    const raw = data.get(key);
    return typeof raw === 'bigint' ? formatCounter(raw, options?.bigint) : snapshot(raw);
  };

  const store = {
    async get(key, options) {
      ops.push(['get', key, options]);
      maybeThrow();
      return read(key, options);
    },
    async getMany(keys, options) {
      ops.push(['getMany', [...keys], options]);
      maybeThrow();
      return keys.map((k) => read(k, options));
    },
    async set(key, value, options) {
      ops.push(['set', key, value, options]);
      maybeThrow();
      data.set(key, snapshot(value));
      return true;
    },
    async add(key, value, options) {
      ops.push(['add', key, value, options]);
      maybeThrow();
      if (data.has(key)) return false;
      data.set(key, snapshot(value));
      return true;
    },
    async replace(key, value, options) {
      ops.push(['replace', key, value, options]);
      maybeThrow();
      if (!data.has(key)) return false;
      data.set(key, snapshot(value));
      return true;
    },
    async delete(key) {
      ops.push(['delete', key]);
      maybeThrow();
      return data.delete(key);
    },
    async incr(key, delta = 1, options) {
      ops.push(['incr', key, delta, options]);
      maybeThrow();
      if (!data.has(key)) {
        if (options?.create === false) return null;
        data.set(key, BigInt(delta));
        return formatCounter(BigInt(delta), options?.bigint);
      }
      const cur = data.get(key);
      if (!isWholeNumber(cur)) throw new ErrorClass('NOT_A_NUMBER', 'Value is not a whole number');
      const next = BigInt(cur) + BigInt(delta);
      data.set(key, next);
      return formatCounter(next, options?.bigint);
    },
    async decr(key, delta = 1, options) {
      ops.push(['decr', key, delta, options]);
      maybeThrow();
      if (!data.has(key)) return null;
      const cur = data.get(key);
      if (!isWholeNumber(cur)) throw new ErrorClass('NOT_A_NUMBER', 'Value is not a whole number');
      const next = BigInt(cur) - BigInt(delta);
      data.set(key, next);
      return formatCounter(next, options?.bigint);
    },
    async compareAndSwap(key, expected, value, options) {
      ops.push(['compareAndSwap', key, expected, value, options]);
      maybeThrow();
      const current = read(key, options);
      const same = expected === null
        ? current === null
        : current !== null && encodeKey(data.get(key)) === encodeKey(snapshot(expected));
      if (!same) return { ok: false, value: current };
      data.set(key, snapshot(value));
      return { ok: true, value: read(key, options) };
    },
  };

  if (withListing) {
    store.list = async (options = {}) => {
      ops.push(['list', options]);
      maybeThrow();
      const prefix = options.prefix ?? '';
      const keys = [...data.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = options.cursor ? Number(options.cursor) : 0;
      const limit = options.limit ?? 100;
      const slice = keys.slice(start, start + limit);
      const next = start + limit < keys.length ? String(start + limit) : null;
      return { keys: slice, cursor: next };
    };
    store.entries = async (options = {}) => {
      ops.push(['entries', options]);
      maybeThrow();
      const prefix = options.prefix ?? '';
      const keys = [...data.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = options.cursor ? Number(options.cursor) : 0;
      const limit = options.limit ?? 100;
      const slice = keys.slice(start, start + limit);
      const next = start + limit < keys.length ? String(start + limit) : null;
      return { entries: slice.map((k) => [k, read(k, options)]), cursor: next };
    };
  }

  return { store, ops, setError };
}
