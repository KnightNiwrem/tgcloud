import { api } from 'sdk';
import { cache } from 'sdk/cache';
import { kv } from 'sdk/kv';
import { defineTask } from '@grammyjs/tgcloud';
import { formatReminder } from '../lib/task-utils.js';

export interface ReminderInput {
  chatId: number;
  text: string;
}

export default defineTask<ReminderInput>(async (input, ctx) => {
  await cache.set('shared:key', 'from-cache', { ttl: 60 });
  await kv.set('shared:key', 'from-kv');
  const label = formatReminder(input.text, ctx.task.schedule?.name);
  await api.sendMessage({ chat_id: input.chatId, text: `${ctx.task.name}: ${label}` });
});
