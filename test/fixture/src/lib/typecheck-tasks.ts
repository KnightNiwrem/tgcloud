// Type-level checks for sdk/tasks and defineTask; never built or run.
import { tasks as rootTasks, TaskError as RootTaskError } from 'sdk';
import { tasks, TaskError, type EnqueueOptions } from 'sdk/tasks';
import { defineTask, type TaskContext } from '@grammyjs/tgcloud';

type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
const assertType = <T extends true>() => {};

interface ReminderPayload {
  chatId: number;
  text: string;
}

// Default and explicitly typed tasks.
export const defaultTask = defineTask(async (input, ctx) => {
  assertType<Equals<typeof input, Record<string, unknown>>>();
  assertType<Equals<typeof ctx, TaskContext>>();
  ctx.task.name.toUpperCase();
  ctx.task.enqueued_at.toFixed();
  ctx.task.run_at.toFixed();
  if (ctx.task.schedule) {
    ctx.task.schedule.name.toUpperCase();
    ctx.task.schedule.time.toFixed();
  }
  await tasks.enqueue(ctx.task.name, input, { delay: 30 });
});

export const typedTask = defineTask<ReminderPayload>(async (input, ctx) => {
  input.chatId.toFixed();
  return tasks.enqueue(ctx.task.name, input, { delay: 60 });
});

export async function checkTasks() {
  // Enqueue without input, with interface input, and with delay / at (number | Date).
  await rootTasks.enqueue('cleanup');
  const payload: ReminderPayload = { chatId: 1, text: 'hi' };
  await tasks.enqueue('sendReminder', payload);
  await tasks.enqueue('sendReminder', payload, { delay: 300 });
  await tasks.enqueue('sendReminder', payload, { at: 1700000000 });
  await tasks.enqueue('sendReminder', {}, { at: new Date() });

  const opts: EnqueueOptions = { delay: 10 };
  await tasks.enqueue('sendReminder', payload, opts);

  try {
    await tasks.enqueue('missing');
  } catch (e) {
    if (e instanceof TaskError || e instanceof RootTaskError) {
      if (e.type === 'TASK_NOT_FOUND' || e.type === 'AT_MILLISECONDS' || e.type === 'FUTURE_CODE') {
        e.description.toUpperCase();
      }
    }
  }

  // ---- Negative checks ----

  // @ts-expect-error delay and at are mutually exclusive
  await tasks.enqueue('sendReminder', payload, { delay: 10, at: 1700000000 });
  // @ts-expect-error explicit undefined is rejected as task input
  await tasks.enqueue('sendReminder', undefined, { delay: 10 });
  // @ts-expect-error primitive task input is rejected
  await tasks.enqueue('sendReminder', 'hello');
  // @ts-expect-error null task input is rejected
  await tasks.enqueue('sendReminder', null);
  // @ts-expect-error array task input is rejected
  await tasks.enqueue('sendReminder', [1, 2, 3]);
  // @ts-expect-error Date task input is rejected
  await tasks.enqueue('sendReminder', new Date());
  // @ts-expect-error function task input is rejected
  await tasks.enqueue('sendReminder', () => {});
  // @ts-expect-error PromiseLike task input is rejected
  await tasks.enqueue('sendReminder', Promise.resolve({}));
  // @ts-expect-error nested bigint fails JSON serialization
  await tasks.enqueue('sendReminder', { id: 1n });
  const optBig: { id?: bigint } = { id: 1n };
  // @ts-expect-error optional-only object with bigint still fails JSON serialization
  await tasks.enqueue('sendReminder', optBig);
  // @ts-expect-error unknown enqueue option
  await tasks.enqueue('sendReminder', payload, { retry: true });

  // @ts-expect-error task return values are ignored (endpoint-style payload return)
  defineTask(async () => ({ ok: true }));
  // @ts-expect-error array is not a valid task input type
  defineTask<string[]>(async () => {});
  // @ts-expect-error PromiseLike is not a valid task input type
  defineTask<Promise<{ ok: true }>>(async () => {});
  // @ts-expect-error task context has no update
  defineTask(async (_input, ctx) => { void ctx.update; });
  // @ts-expect-error task context has no initData
  defineTask(async (_input, ctx) => { void ctx.initData; });
}
