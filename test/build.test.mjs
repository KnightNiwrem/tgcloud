import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '..');
const fixture = path.join(repo, 'test/fixture');
const cli = path.join(repo, 'dist/cli.js');
const tsc = path.join(repo, 'node_modules/typescript/bin/tsc');

// The fixture imports the package by name, as a real bot project would.
fs.mkdirSync(path.join(fixture, 'node_modules/@grammyjs'), { recursive: true });
fs.rmSync(path.join(fixture, 'node_modules/@grammyjs/tgcloud'), { force: true });
fs.symlinkSync(repo, path.join(fixture, 'node_modules/@grammyjs/tgcloud'), 'dir');

test('fixture type-checks against the sdk typings', () => {
  execFileSync(process.execPath, [tsc, '-p', fixture], { stdio: 'inherit' });
});

test('sdk and root declarations pass tsc with skipLibCheck disabled', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tgcloud-grammy-dts-'));
  const tsconfig = {
    compilerOptions: {
      target: 'ES2025',
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      lib: ['ES2025'],
      types: [path.join(repo, 'types/sdk.d.ts')],
      strict: true,
      noEmit: true,
      skipLibCheck: false,
    },
    files: [
      path.join(repo, 'types/sdk.d.ts'),
      path.join(repo, 'dist/index.d.ts'),
    ],
  };
  fs.writeFileSync(path.join(tmp, 'tsconfig.json'), JSON.stringify(tsconfig, null, 2));
  execFileSync(process.execPath, [tsc, '-p', tmp], { stdio: 'inherit' });
});

test('built bot runs without web globals and keeps schema.js standalone', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tgcloud-grammy-'));
  fs.writeFileSync(path.join(tmp, 'package.json'), '{"type":"module"}');
  fs.cpSync(path.join(repo, 'test/mock-sdk'), path.join(tmp, 'node_modules/sdk'), { recursive: true });
  const out = path.join(tmp, 'tgcloud');
  const build = () => spawnSync(process.execPath, [cli, 'build', '--src', path.join(fixture, 'src'), '--out', out], { encoding: 'utf8' });

  const first = build();
  assert.equal(first.status, 0, first.stderr);
  const edited = fs.readFileSync(path.join(out, 'handlers/edited_message.js'), 'utf8');
  assert.match(edited, /from "\.\.\/schema\.js"/);
  assert.doesNotMatch(edited, /table\(/);
  // npm packages live in lib/vendor/, once: never inlined into handlers or duplicated.
  const message = fs.readFileSync(path.join(out, 'handlers/message.js'), 'utf8');
  assert.match(message, /from "\.\.\/lib\/vendor\/grammyjs\/tgcloud\/grammy\.js"/);
  // Tasks are built as standalone flat modules, keeping shared lib imports and external sdk submodules.
  const reminder = fs.readFileSync(path.join(out, 'tasks/sendReminder.js'), 'utf8');
  assert.match(reminder, /from "\.\.\/lib\/task-utils\.js"/);
  assert.match(reminder, /from "sdk\/cache"/);
  assert.match(reminder, /from "sdk\/kv"/);
  assert.ok(fs.existsSync(path.join(out, 'lib/task-utils.js')));
  // Your modules keep their files, found through imports (lib/format.ts only through lib/bot.ts);
  // unimported typecheck files are not deployed.
  assert.match(message, /from "\.\.\/lib\/bot\.js"/);
  assert.match(fs.readFileSync(path.join(out, 'lib/bot.js'), 'utf8'), /from "\.\/format\.js"/);
  assert.ok(fs.existsSync(path.join(out, 'lib/format.js')));
  assert.ok(!fs.existsSync(path.join(out, 'lib/typecheck.js')));
  assert.ok(!fs.existsSync(path.join(out, 'lib/typecheck-stores.js')));
  assert.ok(!fs.existsSync(path.join(out, 'lib/typecheck-tasks.js')));
  const outputs = fs.readdirSync(out, { recursive: true }).filter((f) => f.endsWith('.js'));
  const withGrammy = outputs.filter((f) => fs.readFileSync(path.join(out, f), 'utf8').includes('grammy:core'));
  assert.equal(withGrammy.length, 1, `grammY is in: ${withGrammy.join(', ')}`);
  assert.match(withGrammy[0], /^lib\/vendor\//);
  // A vendor entry re-exports only what the bot imports, so unused exports (e.g. Composer) are tree-shaken.
  const grammyEntry = fs.readFileSync(path.join(out, 'lib/vendor/grammy.js'), 'utf8');
  assert.match(grammyEntry, /InputFile/);
  assert.doesNotMatch(grammyEntry, /Composer/);

  const run = spawnSync(process.execPath, [path.join(repo, 'test/run-bundle.mjs'), tmp], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /OK/);

  // Rebuilds replace their own output but refuse to delete hand-written modules (handlers & tasks).
  assert.equal(build().status, 0);
  fs.writeFileSync(path.join(out, 'handlers/poll.js'), 'export default () => {}');
  const refused = build();
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /handlers\/poll\.js/);
  assert.ok(fs.existsSync(path.join(out, 'handlers/poll.js')));
  fs.rmSync(path.join(out, 'handlers/poll.js'));

  fs.writeFileSync(path.join(out, 'tasks/manualTask.js'), 'export default () => {}');
  const refusedTask = build();
  assert.equal(refusedTask.status, 1);
  assert.match(refusedTask.stderr, /tasks\/manualTask\.js/);
  assert.ok(fs.existsSync(path.join(out, 'tasks/manualTask.js')));

  // A handler whose update type disagrees with its file name fails the build.
  const src = path.join(tmp, 'src');
  fs.mkdirSync(path.join(src, 'handlers'), { recursive: true });
  fs.writeFileSync(path.join(src, 'handlers/message.ts'), "export default toHandler(bot, 'callback_query');");
  const mismatch = spawnSync(process.execPath, [cli, 'build', '--src', src, '--out', path.join(tmp, 'out2')], { encoding: 'utf8' });
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /handlers\/message\.ts handles "callback_query"/);
});

test('task builds, flat-directory enforcement, manifest cleanup, and schedule independence', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tgcloud-grammy-tasks-'));
  const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
  const runBuild = (...args) => spawnSync(process.execPath, [cli, 'build', ...args], { cwd: dir, encoding: 'utf8' });

  // Commented JSONC config with schedules (even referencing a non-existent task) must stay untouched.
  const jsonc = '{\n  // Managed by @tgcloud/cli\n  "schedules": {\n    "nightly": { "task": "doesNotExist", "cron": "0 0 * * *" },\n  },\n}\n';
  write('tgcloud.jsonc', jsonc);

  // Task-only project with leading underscore succeeds.
  write('src/tasks/_cleanup.ts', "import { tasks } from 'sdk/tasks';\nexport default async () => { await tasks.enqueue('_cleanup'); };\n");
  write('src/tasks/digest.ts', "export default async () => {};\n");
  // Empty subdirectories, non-source files, and .d.ts / .d.mts declarations in flat dirs are ignored.
  fs.mkdirSync(path.join(dir, 'src/tasks/empty-dir'), { recursive: true });
  write('src/tasks/notes/README.md', '# notes\n');
  write('src/tasks/types/extra.d.ts', 'export type X = number;\n');
  write('src/tasks/types/extra.d.mts', 'export type Y = string;\n');
  write('src/tasks/1bad.d.mts', 'export type Z = boolean;\n');
  write('src/handlers/types/extra.d.mts', 'export type H = number;\n');
  write('src/endpoints/types/extra.d.mts', 'export type E = number;\n');

  // A file named src/schema.helper.ts is NOT treated as a schema output file (must be inlined, never overwriting tgcloud/schema.helper.js).
  write('src/schema.helper.ts', 'export const helperValue = 42;\n');
  write('tgcloud/schema.helper.js', '// handwritten file outside platform layout\n');
  write('src/tasks/digest.ts', "import { helperValue } from '../schema.helper.js';\nexport default async () => { void helperValue; };\n");

  const ok = runBuild();
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(fs.existsSync(path.join(dir, 'tgcloud/tasks/_cleanup.js')));
  assert.ok(fs.existsSync(path.join(dir, 'tgcloud/tasks/digest.js')));
  assert.equal(fs.readFileSync(path.join(dir, 'tgcloud/schema.helper.js'), 'utf8'), '// handwritten file outside platform layout\n');
  assert.equal(fs.readFileSync(path.join(dir, 'tgcloud.jsonc'), 'utf8'), jsonc);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'tgcloud/.tgcloud-grammy.json'), 'utf8'));
  assert.deepEqual(manifest, ['tasks/_cleanup.js', 'tasks/digest.js']);

  // Manifest recovery: deleting a previously built output directory manually must not crash cleanup with ENOENT.
  fs.rmSync(path.join(dir, 'tgcloud/tasks'), { recursive: true, force: true });
  assert.equal(runBuild().status, 0);
  assert.ok(fs.existsSync(path.join(dir, 'tgcloud/tasks/_cleanup.js')));

  // Unsafe or malformed manifest is refused before deleting anything.
  fs.writeFileSync(path.join(dir, 'tgcloud/.tgcloud-grammy.json'), JSON.stringify(['../tgcloud.jsonc']));
  const unsafeManifest = runBuild();
  assert.equal(unsafeManifest.status, 1);
  assert.match(unsafeManifest.stderr, /Unsafe entry/);
  assert.equal(fs.readFileSync(path.join(dir, 'tgcloud.jsonc'), 'utf8'), jsonc);
  fs.writeFileSync(path.join(dir, 'tgcloud/.tgcloud-grammy.json'), '{not-json');
  const badJsonManifest = runBuild();
  assert.equal(badJsonManifest.status, 1);
  assert.match(badJsonManifest.stderr, /malformed JSON/);
  fs.writeFileSync(path.join(dir, 'tgcloud/.tgcloud-grammy.json'), JSON.stringify(manifest));

  // Unsupported esbuild outputs (e.g. CSS) fail before mutating the output folder or manifest.
  write('src/style.css', 'body { color: red; }\n');
  write('src/tasks/styled.ts', "import '../style.css';\nexport default async () => {};\n");
  write('tgcloud/tasks/styled.css', '/* existing */\n');
  const cssBuild = runBuild();
  assert.equal(cssBuild.status, 1);
  assert.match(cssBuild.stderr, /Unsupported build output "tasks\/styled\.css"/);
  assert.equal(fs.readFileSync(path.join(dir, 'tgcloud/tasks/styled.css'), 'utf8'), '/* existing */\n');
  fs.rmSync(path.join(dir, 'src/style.css'));
  fs.rmSync(path.join(dir, 'src/tasks/styled.ts'));
  fs.rmSync(path.join(dir, 'tgcloud/tasks/styled.css'));

  // Removing a task cleans up its generated output on the next build.
  fs.rmSync(path.join(dir, 'src/tasks/digest.ts'));
  assert.equal(runBuild().status, 0);
  assert.ok(!fs.existsSync(path.join(dir, 'tgcloud/tasks/digest.js')));
  assert.ok(fs.existsSync(path.join(dir, 'tgcloud/tasks/_cleanup.js')));

  // Duplicate schema stems are rejected.
  write('src/schema.ts', 'export const a = 1;\n');
  write('src/schema.js', 'export const a = 1;\n');
  const dupSchema = runBuild();
  assert.equal(dupSchema.status, 1);
  assert.match(dupSchema.stderr, /both compile to schema\.js/);
  fs.rmSync(path.join(dir, 'src/schema.ts'));
  fs.rmSync(path.join(dir, 'src/schema.js'));

  // Duplicate library stems (even with identical contents) are rejected.
  write('src/lib/util.ts', 'export const v = 1;\n');
  write('src/lib/util.js', 'export const v = 1;\n');
  write('src/tasks/_cleanup.ts', "import { v as a } from '../lib/util.ts';\nimport { v as b } from '../lib/util.js';\nexport default async () => { void a; void b; };\n");
  const dupLib = runBuild();
  assert.equal(dupLib.status, 1);
  assert.match(dupLib.stderr, /both compile to lib\/util\.js/);
  fs.rmSync(path.join(dir, 'src/lib/util.ts'));
  fs.rmSync(path.join(dir, 'src/lib/util.js'));

  // User module colliding with a vendor output path is rejected.
  fs.mkdirSync(path.join(dir, 'node_modules/fake-pkg'), { recursive: true });
  write('node_modules/fake-pkg/package.json', '{"name":"fake-pkg","type":"module","main":"index.js"}');
  write('node_modules/fake-pkg/index.js', 'export const x = 1;\n');
  write('src/lib/vendor/fake-pkg.ts', 'export const y = 2;\n');
  write('src/tasks/_cleanup.ts', "import { x } from 'fake-pkg';\nimport { y } from '../lib/vendor/fake-pkg.js';\nexport default async () => { void x; void y; };\n");
  const dupVendor = runBuild();
  assert.equal(dupVendor.status, 1);
  assert.match(dupVendor.stderr, /Output collision.*lib\/vendor\/fake-pkg\.js/);
  fs.rmSync(path.join(dir, 'src/lib/vendor'), { recursive: true });
  write('src/tasks/_cleanup.ts', "import { tasks } from 'sdk/tasks';\nexport default async () => { await tasks.enqueue('_cleanup'); };\n");

  // Invalid task names (hyphen, leading digit) fail and preserve previous output.
  write('src/tasks/bad-name.ts', 'export default async () => {};\n');
  const hyphen = runBuild();
  assert.equal(hyphen.status, 1);
  assert.match(hyphen.stderr, /Task name "bad-name" is invalid/);
  assert.ok(fs.existsSync(path.join(dir, 'tgcloud/tasks/_cleanup.js')));
  fs.rmSync(path.join(dir, 'src/tasks/bad-name.ts'));

  write('src/tasks/1task.ts', 'export default async () => {};\n');
  const digit = runBuild();
  assert.equal(digit.status, 1);
  assert.match(digit.stderr, /Task name "1task" is invalid/);
  fs.rmSync(path.join(dir, 'src/tasks/1task.ts'));

  // Duplicate output stems (e.g. .ts + .js) are rejected.
  write('src/tasks/_cleanup.js', 'export default async () => {};\n');
  const dup = runBuild();
  assert.equal(dup.status, 1);
  assert.match(dup.stderr, /both compile to tasks\/_cleanup\.js/);
  fs.rmSync(path.join(dir, 'src/tasks/_cleanup.js'));

  // Nested source files are rejected uniformly across tasks/, handlers/, and endpoints/.
  for (const [entryDir, rel] of [
    ['tasks', 'daily/sendDigest.ts'],
    ['handlers', 'admin/message.ts'],
    ['endpoints', 'users/getProfile.ts'],
  ]) {
    write(`src/${entryDir}/${rel}`, 'export default async () => {};\n');
    const nested = runBuild();
    assert.equal(nested.status, 1, `expected failure for ${entryDir}/${rel}`);
    assert.match(nested.stderr, new RegExp(`src/${entryDir}/${rel} is nested inside a flat entry directory`));
    fs.rmSync(path.join(dir, `src/${entryDir}/${rel.split('/')[0]}`), { recursive: true });
  }
});

test('init replaces untouched starter files, supports tasks, and refuses to touch your code', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tgcloud-grammy-init-'));
  const starter = "import { api } from 'sdk';\nexport default async () => {};\n";
  const taskStarter = "import { api } from 'sdk';\nexport default async function () {}\n";
  const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
  const jsonc = '{\n  // keep schedules intact\n  "schedules": { "daily": { "task": "digest", "cron": "0 6 * * *" } }\n}\n';
  // What `tgcloud init` leaves behind, with starter hashes recorded.
  write('package.json', JSON.stringify({ name: 'bot', scripts: { deploy: 'tgcloud push', status: 'tgcloud status' } }));
  write('.gitignore', '.tgcloud/\nnode_modules/');
  write('tgcloud.jsonc', jsonc);
  write('AGENTS.md', '# AGENTS.md\n\nIntro.\n\n## What this project is\n');
  write('tgcloud/handlers/message.js', starter);
  write('tgcloud/tasks/sample.js', taskStarter);
  const sha = (s) => createHash('sha256').update(s).digest('hex');
  write('.tgcloud/state.json', JSON.stringify({
    init_templates: {
      'tgcloud/handlers/message.js': `sha256:${sha(starter)}`,
      'tgcloud/tasks/sample.js': `sha256:${sha(taskStarter)}`,
    },
  }));
  fs.mkdirSync(path.join(dir, 'node_modules/@grammyjs'), { recursive: true });
  fs.symlinkSync(repo, path.join(dir, 'node_modules/@grammyjs/tgcloud'), 'dir');
  fs.symlinkSync(path.join(repo, 'node_modules/grammy'), path.join(dir, 'node_modules/grammy'), 'dir');
  const runInit = (...args) => spawnSync(process.execPath, [cli, 'init', ...args], { cwd: dir, encoding: 'utf8' });

  const first = runInit('--github-actions');
  assert.equal(first.status, 0, first.stderr + first.stdout);
  assert.ok(fs.existsSync(path.join(dir, 'src/lib/bot.ts')));
  assert.ok(!fs.existsSync(path.join(dir, 'tgcloud/tasks/sample.js'))); // untouched starter removed
  assert.equal(fs.readFileSync(path.join(dir, 'tgcloud.jsonc'), 'utf8'), jsonc); // schedules untouched
  assert.match(fs.readFileSync(path.join(dir, '.github/workflows/deploy.yml'), 'utf8'), /tgcloud fetch[\s\S]*npm run deploy/);
  assert.match(fs.readFileSync(path.join(dir, 'tgcloud/handlers/message.js'), 'utf8'), /toHandler/); // built from src/
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.deploy, 'tsc && tgcloud-grammy build && tgcloud push');
  assert.equal(pkg.scripts.status, 'tgcloud-grammy build && tgcloud status');
  assert.equal(pkg.scripts.run, 'tgcloud-grammy build && tgcloud run');
  assert.equal(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), '.tgcloud/\nnode_modules/\n# Generated from src/ by tgcloud-grammy build\n/tgcloud/\n');
  const agents = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8');
  assert.match(agents, /Intro\.\n\n## This project is TypeScript[\s\S]*## What this project is/);
  assert.match(agents, /src\/tasks\/<name>\.ts/);

  // Repeated init is idempotent and does not duplicate AGENTS.md section.
  assert.equal(runInit().status, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), agents);

  // `add` takes `tgcloud add` targets including tasks, writes TypeScript starters, keeps existing files and rejects typos.
  const add = (...args) => spawnSync(process.execPath, [cli, 'add', ...args], { cwd: dir, encoding: 'utf8' });
  const added = add(
    'handlers/callback_query',
    'handlers/message',
    'endpoints/getUser',
    'tasks/sendReminder',
    'src/tasks/cleanup.ts',
    'tgcloud/tasks/_nightly.js',
    'lib/util/math',
  );
  assert.equal(added.status, 0, added.stderr);
  assert.match(fs.readFileSync(path.join(dir, 'src/handlers/callback_query.ts'), 'utf8'), /toHandler\(bot, 'callback_query'\)/);
  assert.match(fs.readFileSync(path.join(dir, 'src/endpoints/getUser.ts'), 'utf8'), /defineEndpoint/);
  assert.match(fs.readFileSync(path.join(dir, 'src/tasks/sendReminder.ts'), 'utf8'), /defineTask/);
  assert.match(fs.readFileSync(path.join(dir, 'src/tasks/cleanup.ts'), 'utf8'), /tasks\.enqueue\('cleanup'/);
  assert.match(fs.readFileSync(path.join(dir, 'src/tasks/_nightly.ts'), 'utf8'), /defineTask/);
  assert.ok(fs.existsSync(path.join(dir, 'src/lib/util/math.ts')));
  assert.match(added.stdout, /message\.ts exists, kept/);

  // Keeping existing task files across all supported extensions (.ts, .js, .mts, .mjs) and custom --src.
  assert.match(add('tasks/sendReminder').stdout, /sendReminder\.ts exists, kept/);
  write('src/tasks/existingJs.js', 'export default async () => {};\n');
  write('src/tasks/existingMts.mts', 'export default async () => {};\n');
  write('src/tasks/existingMjs.mjs', 'export default async () => {};\n');
  const keptExts = add('tasks/existingJs', 'tasks/existingMts', 'tasks/existingMjs');
  assert.equal(keptExts.status, 0, keptExts.stderr);
  assert.match(keptExts.stdout, /existingJs\.js exists, kept/);
  assert.match(keptExts.stdout, /existingMts\.mts exists, kept/);
  assert.match(keptExts.stdout, /existingMjs\.mjs exists, kept/);
  assert.ok(!fs.existsSync(path.join(dir, 'src/tasks/existingJs.ts')));
  assert.ok(!fs.existsSync(path.join(dir, 'src/tasks/existingMts.ts')));
  assert.ok(!fs.existsSync(path.join(dir, 'src/tasks/existingMjs.ts')));
  assert.equal(add('tasks/customTask', '--src', 'bot-src').status, 0);
  assert.ok(fs.existsSync(path.join(dir, 'bot-src/tasks/customTask.ts')));

  // Invalid targets in a batch write nothing, and punctuation gives task-specific error.
  const typo = add('handlers/inline_query', 'handlers/callback_querry');
  assert.equal(typo.status, 1);
  assert.match(typo.stderr, /"callback_querry" is not an update type/);
  assert.ok(!fs.existsSync(path.join(dir, 'src/handlers/inline_query.ts')));
  const badTask = add('tasks/validOne', 'tasks/bad-name');
  assert.equal(badTask.status, 1);
  assert.match(badTask.stderr, /Task name "bad-name" is invalid/);
  assert.ok(!fs.existsSync(path.join(dir, 'src/tasks/validOne.ts')));
  const punctTask = add('tasks/bad.name');
  assert.equal(punctTask.status, 1);
  assert.match(punctTask.stderr, /Task name "bad\.name" is invalid/);
  const nestedTask = add('tasks/daily/digest');
  assert.equal(nestedTask.status, 1);
  assert.match(nestedTask.stderr, /tasks\/ is flat/);
  assert.match(add('handlers').stderr, /Available: .*inline_query/);
  assert.equal(spawnSync(process.execPath, [cli, 'build'], { cwd: dir }).status, 0);

  // Hand-written code in tgcloud/ (including tasks/) is never deleted.
  write('tgcloud/lib/mine.js', 'export const x = 1;');
  const refused = runInit();
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /tgcloud\/lib\/mine\.js/);
  assert.ok(fs.existsSync(path.join(dir, 'tgcloud/lib/mine.js')));
  fs.rmSync(path.join(dir, 'tgcloud/lib/mine.js'));

  write('tgcloud/tasks/handwritten.js', 'export default () => {};');
  const refusedTaskInit = runInit();
  assert.equal(refusedTaskInit.status, 1);
  assert.match(refusedTaskInit.stderr, /tgcloud\/tasks\/handwritten\.js/);
  assert.ok(fs.existsSync(path.join(dir, 'tgcloud/tasks/handwritten.js')));

  // Existing src/tasks/ suppresses creating the starter bot during init.
  const tasksOnly = fs.mkdtempSync(path.join(os.tmpdir(), 'tgcloud-grammy-init-tasks-'));
  fs.writeFileSync(path.join(tasksOnly, 'package.json'), JSON.stringify({ name: 'tasks-bot' }));
  fs.writeFileSync(path.join(tasksOnly, 'tgcloud.jsonc'), '{}');
  fs.mkdirSync(path.join(tasksOnly, 'src/tasks'), { recursive: true });
  fs.writeFileSync(path.join(tasksOnly, 'src/tasks/job.ts'), 'export default async () => {};\n');
  const tasksOnlyInit = spawnSync(process.execPath, [cli, 'init'], { cwd: tasksOnly, encoding: 'utf8' });
  assert.equal(tasksOnlyInit.status, 0, tasksOnlyInit.stderr + tasksOnlyInit.stdout);
  assert.ok(!fs.existsSync(path.join(tasksOnly, 'src/lib/bot.ts')));
  assert.ok(!fs.existsSync(path.join(tasksOnly, 'src/handlers/message.ts')));
  assert.ok(fs.existsSync(path.join(tasksOnly, 'tgcloud/tasks/job.js')));

  // Existing src/lib/bot.mts works with both init and add (imports ../lib/bot.mjs), and malformed manifest fails cleanly in init.
  const mtsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tgcloud-grammy-init-mts-'));
  fs.writeFileSync(path.join(mtsDir, 'package.json'), JSON.stringify({ name: 'mts-bot' }));
  fs.writeFileSync(path.join(mtsDir, 'tgcloud.jsonc'), '{}');
  fs.mkdirSync(path.join(mtsDir, 'src/lib'), { recursive: true });
  fs.writeFileSync(path.join(mtsDir, 'src/lib/bot.mts'), "import { createBot } from '@grammyjs/tgcloud/grammy';\nexport const bot = createBot();\n");
  fs.mkdirSync(path.join(mtsDir, 'node_modules/@grammyjs'), { recursive: true });
  fs.symlinkSync(repo, path.join(mtsDir, 'node_modules/@grammyjs/tgcloud'), 'dir');
  fs.symlinkSync(path.join(repo, 'node_modules/grammy'), path.join(mtsDir, 'node_modules/grammy'), 'dir');
  const mtsInit = spawnSync(process.execPath, [cli, 'init'], { cwd: mtsDir, encoding: 'utf8' });
  assert.equal(mtsInit.status, 0, mtsInit.stderr + mtsInit.stdout);
  assert.ok(!fs.existsSync(path.join(mtsDir, 'src/lib/bot.ts')));
  assert.match(fs.readFileSync(path.join(mtsDir, 'src/handlers/message.ts'), 'utf8'), /from '\.\.\/lib\/bot\.mjs'/);
  const mtsAdd = spawnSync(process.execPath, [cli, 'add', 'handlers/callback_query'], { cwd: mtsDir, encoding: 'utf8' });
  assert.equal(mtsAdd.status, 0, mtsAdd.stderr);
  assert.match(fs.readFileSync(path.join(mtsDir, 'src/handlers/callback_query.ts'), 'utf8'), /from '\.\.\/lib\/bot\.mjs'/);
  assert.equal(spawnSync(process.execPath, [cli, 'build'], { cwd: mtsDir }).status, 0);

  fs.writeFileSync(path.join(mtsDir, 'tgcloud/.tgcloud-grammy.json'), '{bad');
  const badManifestInit = spawnSync(process.execPath, [cli, 'init'], { cwd: mtsDir, encoding: 'utf8' });
  assert.equal(badManifestInit.status, 1);
  assert.match(badManifestInit.stderr, /malformed JSON/);
});
