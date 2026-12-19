import { InputFile, session, type Context, type SessionFlavor } from 'grammy';
import { tasks } from 'sdk/tasks';
import { createBot, kvStorage } from '@grammyjs/tgcloud/grammy';
import { echo } from './format.js';

type BotContext = Context & SessionFlavor<{ count: number }>;

export const bot = createBot<BotContext>();
bot.use(session({ initial: () => ({ count: 0 }), storage: kvStorage({ consistent: true, ttl: 3600 }) }));
bot.command('start', (ctx) => ctx.reply(`Hi, I am @${ctx.me.username}`));
bot.command('file', (ctx) => ctx.replyWithDocument(new InputFile(Uint8Array.of(104, 105), 'a.txt')));
bot.command('remind', async (ctx) => {
  ctx.session.count += 1;
  await tasks.enqueue('sendReminder', { chatId: ctx.chat.id, text: 'Stretch!' }, { delay: 60 });
  await ctx.reply(`reminded #${ctx.session.count}`);
});
bot.on('message:text', (ctx) => ctx.reply(echo(ctx.message.text)));
bot.callbackQuery('ping', (ctx) => ctx.answerCallbackQuery('pong'));
