// Mock of `sdk/cache`: independent in-memory store built from the shared mock factory.
import { createStoreMock } from './store.js';

export class CacheError extends Error {
  constructor(type, description, parameters) {
    super(description);
    Object.assign(this, { type, description, parameters });
  }
}

const mock = createStoreMock({ ErrorClass: CacheError });
export const cache = mock.store;
export const cacheOps = mock.ops;
export const setCacheError = mock.setError;
