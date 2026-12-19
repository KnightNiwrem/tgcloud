// Mock of `sdk/kv`: independent in-memory store with listing, built from the shared mock factory.
import { createStoreMock } from './store.js';

export class KvError extends Error {
  constructor(type, description, parameters) {
    super(description);
    Object.assign(this, { type, description, parameters });
  }
}

const mock = createStoreMock({ withListing: true, ErrorClass: KvError });
export const kv = mock.store;
export const kvOps = mock.ops;
export const setKvError = mock.setError;
