// Mock of `sdk/tasks`: records enqueued tasks.
export class TaskError extends Error {
  constructor(type, description, parameters) {
    super(description);
    Object.assign(this, { type, description, parameters });
  }
}

export const enqueued = [];
export const tasks = {
  async enqueue(name, input = {}, options) {
    enqueued.push({ name, input, options });
  },
};
