// Work made outside the factory: edits in the main folder, and branches in other working copies.
// It is shown to Ben, tested with the latest game, playable, and joins the game only when he says so.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { install, runTests } from './builder.mjs';
import { serve } from '../serve.mjs';

const exec = promisify(execFile);
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const SECRET = /(^|\/)(\.env(\..+)?|.*\.(pem|key|p12|pfx)|id_(rsa|ed25519)|credentials\.json)$/i;
const MAIN = 'main-folder';
export const OWN = 'Made outside the factory.'; // marks these changes for the release page

export async function createOutside({ root, check = runTests, prepare = install }) {
  root = await realpath(root);
  const factory = [root, path.join(root, '.builds/release'), path.join(root, '.builds/ideas')];
  const git = async (cwd, ...args) => (await exec('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout;
  const line = async (...args) => (await git(...args)).trim();
  let changed = () => {};
  let found = [];
  let running = null;
  const status = {}; // id -> { status, error, head, base }
  const previews = {};

  async function edits(cwd) {
    const parts = (await git(cwd, 'status', '--porcelain', '-z', '--untracked-files=all')).split('\0');
    const files = [];
    for (let i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      files.push(parts[i].slice(3));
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
      if (!unsaved.length && !ahead) continue;
      const saved = (await git(root, 'diff', '--name-only', '-z', `HEAD...${branch}`)).split('\0').filter(Boolean);
      const subject = ahead ? await line(root, 'log', '-1', '--no-merges', '--format=%s', `HEAD..${branch}`) : '';
      next.push({ id: branch, name: subject || branch, cwd, branch, files: [...new Set([...saved, ...unsaved])].sort(), unsaved: unsaved.length > 0, head: await line(root, 'rev-parse', branch), base });
    }
    return next;
  }

  async function refresh() {
    const next = await scan();
    for (const item of next) {
      const s = status[item.id];
      // A test result covers only what was tested, on top of the game as it was then
      if (s?.status === 'ready' && (item.unsaved || s.head !== item.head || s.base !== item.base)) { delete status[item.id]; endPreview(item.id); }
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

  function begin(id, work) {
    if (running) fail(409, 'Something else is being checked. Try again when it finishes.');
    status[id] = { status: 'checking', startedAt: new Date().toISOString() };
    changed();
    running = (async () => {
      try { await work(); } catch (e) { status[id] = { status: 'failed', error: (e.stderr || e.message).trim().slice(0, 1200) }; }
      await refresh();
    })().finally(() => { running = null; changed(); });
  }
  async function test(cwd) {
    const result = await check({ cwd, signal: new AbortController().signal });
    if (!result.ok) throw new Error(`The tests failed:\n${result.detail}`);
  }

  await refresh();
  return {
    onChange(listener) { changed = listener; },
    refresh: async () => { if (!running) await refresh(); },
    async check(id, title) {
      await refresh();
      const item = get(id);
      if (!item.branch) fail(400, 'These can be added directly.');
      const name = item.unsaved ? clean(title) : '';
      begin(id, async () => {
        if (item.unsaved) {
          await git(item.cwd, 'add', '-A');
          await git(item.cwd, 'commit', '-q', '-m', name);
        }
        try { await git(item.cwd, 'merge', '--no-edit', item.base); } catch {
          await git(item.cwd, 'merge', '--abort').catch(() => {});
          throw new Error('This changes the same lines as newer work in the game, so it can’t be combined automatically. Your work is safe. Ask Claude to combine them.');
        }
        if (!item.cwd.startsWith(root + path.sep)) await prepare({ cwd: item.cwd }); // copies inside this folder share its tools
        await test(item.cwd);
        endPreview(id);
        previews[id] = await serve(0, path.join(item.cwd, 'public') + path.sep);
        status[id] = { status: 'ready', head: await line(item.cwd, 'rev-parse', 'HEAD'), base: item.base };
      });
    },
    async add(id, title) {
      await refresh();
      const item = get(id);
      const name = clean(title);
      if (!item.branch) {
        begin(id, async () => {
          await test(root);
          await git(root, 'add', '-A', '--', ...item.files);
          await git(root, 'commit', '-q', '-m', `${name}\n\n${OWN}`, '--', ...item.files);
          delete status[id];
        });
        return;
      }
      if (running) fail(409, 'Something else is being checked. Try again when it finishes.');
      if (status[id]?.status !== 'ready') fail(400, 'Check these changes first.');
      try { await git(root, 'merge', '--no-ff', '-m', `${name}\n\n${OWN}`, item.head); } catch (e) {
        await git(root, 'merge', '--abort').catch(() => {});
        fail(409, `It could not be added, so nothing changed. ${(e.stderr || e.message).trim().slice(0, 300)}`);
      }
      delete status[id];
      endPreview(id);
      await refresh();
    },
    view: () => found.map(({ cwd, head, base, ...item }) => ({ ...item, ...status[item.id] && { status: status[item.id].status, error: status[item.id].error, startedAt: status[item.id].startedAt }, preview: previews[item.id] ? `http://127.0.0.1:${previews[item.id].address().port}/` : null })),
    idle: async () => { await running; },
    close: () => Object.keys(previews).forEach(endPreview),
  };
}
