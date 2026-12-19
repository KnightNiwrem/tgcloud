## This project is TypeScript + grammY: edit `src/`, never `tgcloud/`

The bot is written in TypeScript under `src/` and compiled by
[`@grammyjs/tgcloud`](node_modules/@grammyjs/tgcloud/README.md) into `tgcloud/`. Everything in
`tgcloud/` is **generated** and gitignored: edits there are overwritten by the
next build, and `npm run deploy` / `status` / `run` build it first. The
rest of this file describes the platform and the generated `tgcloud/` layout;
its rules (no npm at runtime, no Node built-ins, relative imports with `.js`)
apply to `src/` too.

| Source | Builds to | What it is |
|---|---|---|
| `src/lib/bot.ts` | `tgcloud/lib/bot.js` | The grammY bot: commands and handlers. Put shared code in `src/lib/`; files there are deployed when something imports them. |
| `src/handlers/<type>.ts` | `tgcloud/handlers/<type>.js` | One line per update type the bot receives: `export default toHandler(bot, '<type>')`. To receive e.g. `callback_query`, run `npx tgcloud-grammy add handlers/callback_query`; without the file, those updates never arrive. |
| `src/endpoints/<name>.ts` | `tgcloud/endpoints/<name>.js` | Mini App backend: `export default defineEndpoint(...)` from `@grammyjs/tgcloud`. |
| `src/tasks/<name>.ts` | `tgcloud/tasks/<name>.js` | Background task: `export default defineTask(...)` from `@grammyjs/tgcloud`. |
| `src/schema.ts` | `tgcloud/schema.js` | Database tables. |
| npm packages | `tgcloud/lib/vendor/` | Bundled at build time; only what you import. |

To add a module, use `npx tgcloud-grammy add handlers/<update_type>` (or `endpoints/<name>`, `tasks/<name>`, `lib/<name>`), not `tgcloud add`: it writes TypeScript into `src/`, while `tgcloud add` writes JavaScript into `tgcloud/`, which the build refuses to overwrite.

- Bot API: grammY's `ctx.reply(...)`, `ctx.api.*`, routed through the
  platform's `api` (no token needed). The platform `sdk` (`db`, `fetch`,
  `cache`, `kv`, `tasks`, …) is typed: `import { db, fetch, cache, kv, tasks } from 'sdk'`
  (or submodules `sdk/db`, `sdk/api`, `sdk/fetch`, `sdk/cache`, `sdk/kv`, `sdk/tasks`).
- Background tasks live in `src/tasks/<name>.ts` (`defineTask`). Deploy first,
  then enqueue with `tasks.enqueue('<name>', input, { delay: 60 })` (relative
  seconds) or `{ at: unixSeconds }` / `{ at: new Date(...) }` (never `Date.now()`
  ms). Tasks run at most once with no automatic retries, and cron schedules live
  in `tgcloud.jsonc`.
- Use `cache` for volatile data and `kv` for persistent keyed data. For grammY
  sessions without a database table, use `kvStorage()` from
  `@grammyjs/tgcloud/grammy` (pass `{ consistent: true }` for multi-step dialogs).
- Globals: only `console`, `TextEncoder`/`TextDecoder`, `crypto`. **No**
  `setTimeout`, `URL`, `atob`, `Buffer`, or global `fetch` (`npm run typecheck`
  flags them), and no dynamic `import()` (`npm run build` rejects it).
- npm packages that need Node.js built-ins fail the build.

```
npm run typecheck   # tsc
npm run build       # src/ → tgcloud/
npm run status      # build + compare with the cloud
npm run run -- handlers/message '{ chat: { id: 1, type: "private" }, from: { id: 1, is_bot: false, first_name: "U" }, text: "hi", message_id: 1, date: 0 }'
npm run run -- tasks/sendReminder '{ chatId: 1, text: "hi" }'   # real side effects; enqueues target deployed code
npm run deploy      # typecheck + build + tgcloud push
```

