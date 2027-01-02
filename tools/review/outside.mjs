// Work made outside the factory: edits in the main folder, and branches in other working copies.
// It is shown to Ben, tested with the latest game, playable, and joins the game only when he says so.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { install, runClaude, runTests } from './builder.mjs';
import { serve } from '../serve.mjs';

const exec = promisify(execFile);
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const SECRET = /(^|\/)(\.env(\..+)?|.*\.(pem|key|p12|pfx)|id_(rsa|ed25519)|credentials\.json)$/i;
const PROTECTED = /^(proposals|\.claude|\.github|tools\/review)\//; // Claude may settle a clash here, but not change anything else here
const MAIN = 'main-folder';
const FIX = 'fix-release'; // where Claude repairs the game itself when a release check fails
const FIX_NAME = 'Fix the failing release check';
const AT_ONCE = 2; // each check runs the whole test suite in its own Chrome
export const OWN = 'Made outside the factory.'; // marks these changes for the release page

const promptFor = (item, clashes, failure) => `You are finishing a change to this parkour game that someone made by hand. This folder is a temporary copy ${item.branch === FIX ? 'of the latest game, whose tests fail' : `holding their change (“${item.name}”, branch ${item.branch}) combined with the latest game`}. Read CLAUDE.md first and follow it.

${clashes.length ? `Both sides changed the same lines. These files hold git conflict markers:\n${clashes.map(f => `- ${f}`).join('\n')}\nBetween <<<<<<< and ======= is the hand-made change; between ======= and >>>>>>> is the latest game. Work out what each side was for and keep both behaviours. Remove every marker. If the two truly can't both hold, keep the latest game's behaviour and say so.` : 'The two combined cleanly, but the tests fail.'}
${failure ? `\nThe last test run failed with:\n${failure}\n` : ''}
- Change only what this needs. Never weaken, skip or delete a test to make it pass. If a test is wrong, say so and leave it.
- Do not use git: your work is saved for you. Do not edit proposals/, .claude/, .github/ or tools/review/, except to settle a clash in a file listed above.
- You can run only "npm test" and "node --test tests/NAME.test.mjs". Finish with all tests passing.

End with a short plain-English summary for Ben, who will play it next: what each side had changed, how you put them together, anything that was lost, and what to try when playing. At most 100 words.
`;

export async function createOutside({ root, agent = runClaude, check = runTests, prepare = install }) {
  root = await realpath(root);
  const factory = [root, path.join(root, '.builds/release'), path.join(root, '.builds/ideas')];
  const git = async (cwd, ...args) => (await exec('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout;
  const line = async (...args) => (await git(...args)).trim();
  let changed = () => {};
  let found = [];
  const waiting = []; // checks that have not started
  const running = new Set();
  let adding = false; // one change joins the game at a time
  const status = {}; // id -> { status, error, head, base }
  const previews = {};

  async function edits(cwd, unstaged = false) {
    // Looking must never hold a lock that a check in the same copy needs
    const parts = (await git(cwd, '--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all')).split('\0');
    const files = [];
    for (let i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      if (!unstaged || parts[i][1] !== ' ') files.push(parts[i].slice(3)); // staged files came from the merge
      if (/^[RC]/.test(parts[i])) files.push(parts[++i]); // a rename also lists its old name
    }
    return files;
  }

  async function scan() {
    const base = await line(root, 'rev-parse', 'HEAD');
    const next = [];
    const loose = (await edits(root)).filter(f => !f.startsWith('proposals/')); // the factory looks after those
    if (loose.length) next.push({ id: MAIN, name: 'Edits in your main folder', cwd: root, files: loose, unsaved: true, head: base, base });
    for (const block of (await git(root, 'worktree', 'list', '--porcelain')).split('\n\n')) {
      const cwd = block.match(/^worktree (.+)$/m)?.[1];
      const branch = block.match(/^branch refs\/heads\/(.+)$/m)?.[1];
      if (!cwd || !branch || factory.includes(cwd) || branch.startsWith('build/') || !existsSync(cwd)) continue;
      const unsaved = await edits(cwd);
      const ahead = Number(await line(root, 'rev-list', '--count', `HEAD..${branch}`));
      if (!unsaved.length && !ahead && !(branch === FIX && status[FIX])) continue;
      const saved = (await git(root, 'diff', '--name-only', '-z', `HEAD...${branch}`)).split('\0').filter(Boolean);
      const subject = ahead ? await line(root, 'log', '-1', '--no-merges', '--format=%s', `HEAD..${branch}`) : '';
      next.push({ id: branch, name: branch === FIX ? FIX_NAME : subject || branch, cwd, branch, files: [...new Set([...saved, ...unsaved])].sort(), unsaved: unsaved.length > 0, head: await line(root, 'rev-parse', branch), base });
    }
    return next;
  }

  let looking = Promise.resolve();
  const refresh = () => (looking = looking.catch(() => {}).then(look));
  async function look() {
    const next = await scan();
    for (const item of next) {
      const s = status[item.id];
      // A test result covers only what was tested, on top of the game as it was then
      if (s?.status !== 'ready' || (!item.unsaved && s.head === item.head && s.base === item.base)) continue;
      delete status[item.id];
      endPreview(item.id);
      // Only the game moved on, so Ben need not ask again
      if (!item.unsaved && s.head === item.head) begin(item.id, () => combine(item));
    }
    if (JSON.stringify(next) !== JSON.stringify(found)) { found = next; changed(); }
  }
  function endPreview(id) { previews[id]?.close(); delete previews[id]; }

  function get(id) {
    const item = found.find(f => f.id === id);
    if (!item) fail(404, 'Those changes are no longer there.');
    const secrets = item.files.filter(f => SECRET.test(f));
    if (secrets.length) fail(400, `This includes what looks like a private file, and releases are public: ${secrets.join(', ')}. Add it to .gitignore first.`);
    return item;
  }
  const clean = title => {
    if (typeof title !== 'string' || !title.trim()) fail(400, 'Give these changes a short name.');
    return title.trim().split('\n')[0].slice(0, 100);
  };

  const stops = {}; // id -> controller, while Claude is working
  const busy = id => ['waiting', 'checking', 'fixing'].includes(status[id]?.status);
  function begin(id, work) {
    if (busy(id)) fail(409, 'This is already being checked.');
    status[id] = { status: 'waiting' };
    waiting.push({ id, work });
    next();
    changed();
  }
  function next() {
    while (running.size < AT_ONCE && waiting.length) {
      const { id, work } = waiting.shift();
      status[id] = { status: 'checking', startedAt: new Date().toISOString() };
      const job = (async () => {
        try { await work(); } catch (e) { status[id] = { status: 'failed', error: (e.stderr || e.message).trim().slice(0, 1200), canFix: e.canFix }; }
        await refresh().catch(() => {});
      })().finally(() => { running.delete(job); next(); changed(); });
      running.add(job);
    }
  }
  async function alone(work) {
    if (adding) fail(409, 'Another change is being added. Try again in a moment.');
    adding = true;
    try { return await work(); } finally { adding = false; }
  }
  async function test(cwd, signal = new AbortController().signal) {
    const result = await check({ cwd, signal });
    if (!result.ok) throw Object.assign(new Error(`The tests failed:\n${result.detail}`), { canFix: 'tests' });
  }

  // Saves the work, brings in the latest game, and runs every test on the result
  async function combine(item, name) {
    const base = await line(root, 'rev-parse', 'HEAD'); // it may have moved while this waited
    if (name) {
      await git(item.cwd, 'add', '-A');
      await git(item.cwd, 'commit', '-q', '-m', name);
    }
    try { await git(item.cwd, 'merge', '--no-edit', base); } catch {
      await git(item.cwd, 'merge', '--abort').catch(() => {});
      throw Object.assign(new Error('This changes the same lines as newer work in the game. Your work is safe. Claude can put the two together for you.'), { canFix: 'clash' });
    }
    if (!item.cwd.startsWith(root + path.sep)) await prepare({ cwd: item.cwd }); // copies inside this folder share its tools
    await test(item.cwd);
    endPreview(item.id);
    previews[item.id] = await serve(0, path.join(item.cwd, 'public') + path.sep);
    status[item.id] = { status: 'ready', head: await line(item.cwd, 'rev-parse', 'HEAD'), base };
  }

  // Claude settles a clash or failing tests in a throwaway copy. Ben's copy moves on only if every test passes.
  async function fix(item, name, failure, passed) {
    const stop = stops[item.id] = new AbortController();
    const startedAt = new Date().toISOString();
    const progress = text => { status[item.id] = { status: 'fixing', startedAt, activity: text }; changed(); };
    const cwd = path.join(root, '.builds', `combine-${item.branch.replace(/[^\w.-]/g, '-')}`);
    const clear = async () => { await git(root, 'worktree', 'remove', '--force', cwd).catch(() => {}); };
    try {
      progress('Making a temporary copy');
      if (name) {
        await git(item.cwd, 'add', '-A');
        await git(item.cwd, 'commit', '-q', '-m', name);
      }
      const base = await line(root, 'rev-parse', 'HEAD');
      await clear();
      await git(root, 'worktree', 'add', '--detach', cwd, item.branch);
      const merged = await git(cwd, 'merge', '--no-edit', base).then(() => true, () => false);
      const clashes = merged ? [] : (await git(cwd, 'diff', '--name-only', '--diff-filter=U', '-z')).split('\0').filter(Boolean);
      if (!merged && !clashes.length) throw new Error('These could not be combined, and it isn’t clear why. Your work is safe.');
      const text = async f => { try { return await readFile(path.join(cwd, f), 'utf8'); } catch { return ''; } };
      for (const f of clashes) if (!/^<{7}/m.test(await text(f))) throw new Error(`Both sides changed ${f} in a way that can’t be mixed, such as two versions of a picture. Your work is safe. Tell Claude in chat which one to keep.`);
      let summary = '';
      let tested = false;
      if (failure && !clashes.length) { // it may have been a one-off, or newer work may have fixed it
        progress('Running the tests again');
        const again = await check({ cwd, signal: stop.signal });
        stop.signal.throwIfAborted();
        tested = again.ok;
        if (!again.ok) failure = again.detail;
      }
      if (tested && item.branch === FIX) {
        delete status[FIX];
        await git(root, 'worktree', 'remove', '--force', item.cwd);
        passed?.();
        return;
      }
      if (!tested && (clashes.length || failure)) {
        progress(clashes.length ? 'Reading both versions' : 'Reading the failing tests');
        ({ summary } = await agent({ cwd, prompt: promptFor(item, clashes, failure), signal: stop.signal, progress }));
        stop.signal.throwIfAborted();
        for (const f of clashes) if (/^(<{7}|>{7})/m.test(await text(f))) throw Object.assign(new Error(`Claude didn’t finish combining ${f}. Your work is safe.`), { canFix: 'clash' });
        const strayed = (await edits(cwd, true)).filter(f => PROTECTED.test(f) && !clashes.includes(f));
        if (strayed.length) throw new Error(`Claude changed files it shouldn’t have, so this was thrown away: ${strayed.join(', ')}`);
        await git(cwd, 'add', '-A');
        await git(cwd, 'commit', '-q', '--allow-empty', '-m', clashes.length ? `Combine ${item.branch} with the latest game` : item.branch === FIX ? FIX_NAME : `Fix the tests for ${item.branch}`);
      }
      if (!tested) {
        progress('Running every test');
        await test(cwd, stop.signal);
      }
      stop.signal.throwIfAborted();
      const head = await line(cwd, 'rev-parse', 'HEAD');
      try { await git(item.cwd, 'merge', '--ff-only', head); } catch { throw Object.assign(new Error('Your copy changed while Claude was working, so the result wasn’t used. Your work is safe. Try again.'), { canFix: 'clash' }); }
      endPreview(item.id);
      previews[item.id] = await serve(0, path.join(item.cwd, 'public') + path.sep);
      status[item.id] = { status: 'ready', head, base, summary };
    } catch (e) {
      if (!stop.signal.aborted) throw Object.assign(e, { canFix: e.canFix ?? (failure ? 'tests' : undefined) });
      throw Object.assign(new Error('Stopped. Your work is as you left it.'), { canFix: failure ? 'tests' : 'clash' });
    } finally {
      delete stops[item.id];
      await clear();
    }
  }

  await refresh();
  return {
    onChange(listener) { changed = listener; },
    refresh,
    async check(id, title) {
      await refresh();
      const item = get(id);
      if (!item.branch) fail(400, 'These can be added directly.');
      const name = item.unsaved ? clean(title) : '';
      begin(id, () => combine(item, name));
    },
    async fix(id, title) {
      await refresh();
      const item = get(id);
      const s = status[id];
      if (!item.branch || s?.status !== 'failed' || !s.canFix) fail(400, 'There is nothing here for Claude to fix.');
      const name = item.unsaved ? clean(title) : '';
      begin(id, () => fix(item, name, s.canFix === 'tests' ? s.error : ''));
    },
    // The game itself fails its tests. `passed` is called if they pass after all.
    async fixGame(failure, passed) {
      await refresh();
      if (busy(FIX) || found.find(f => f.id === FIX)?.files.length) fail(409, 'A fix is already on the board. Finish that one first.');
      const cwd = path.join(root, '.builds', FIX);
      if (existsSync(cwd)) await git(root, 'worktree', 'remove', '--force', cwd);
      await git(root, 'worktree', 'add', '-q', '-B', FIX, cwd, 'HEAD');
      status[FIX] = { status: 'failed', error: failure, canFix: 'tests' };
      await refresh();
      begin(FIX, () => fix(get(FIX), '', failure, passed));
    },
    stop(id) { stops[id]?.abort(); },
    // Work with unsaved edits needs a name, and may not be finished, so it is left out
    async checkAll() {
      await refresh();
      for (const item of found) if (item.branch && !item.unsaved && !status[item.id] && !item.files.some(f => SECRET.test(f))) begin(item.id, () => combine(item));
    },
    async add(id, title) {
      await refresh();
      const item = get(id);
      const name = clean(title);
      if (!item.branch) {
        begin(id, () => alone(async () => {
          await test(root);
          await git(root, 'add', '-A', '--', ...item.files);
          await git(root, 'commit', '-q', '-m', `${name}\n\n${OWN}`, '--', ...item.files);
          delete status[id];
        }));
        return;
      }
      if (status[id]?.status !== 'ready') fail(400, 'Check these changes first.');
      await alone(async () => {
        try { await git(root, 'merge', '--no-ff', '-m', `${name}\n\n${OWN}`, item.head); } catch (e) {
          await git(root, 'merge', '--abort').catch(() => {});
          fail(409, `It could not be added, so nothing changed. ${(e.stderr || e.message).trim().slice(0, 300)}`);
        }
        delete status[id];
        endPreview(id);
      });
      await refresh();
    },
    view: () => found.map(({ cwd, head, base, ...item }) => ({ ...item, ...status[item.id] && { status: status[item.id].status, error: status[item.id].error, startedAt: status[item.id].startedAt, canFix: status[item.id].canFix, activity: status[item.id].activity, summary: status[item.id].summary }, preview: previews[item.id] ? `http://127.0.0.1:${previews[item.id].address().port}/` : null })),
    idle: async () => { while (running.size || waiting.length) await Promise.all(running); },
    close: () => { Object.values(stops).forEach(s => s.abort()); Object.keys(previews).forEach(endPreview); },
  };
}
