// Releases the game. Ben picks the changes; that exact version is put together, tested and
// playable here; then it goes to GitHub, is tested again, merged, put live on Railway and checked.
// Each release is one commit on main holding the chosen version, so a change left out
// is never published and simply waits for a later release.
// Railway is reached through the sign-in on this computer, so GitHub holds no deploy token.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { install, runTests } from './builder.mjs';
import { serve } from '../serve.mjs';

const exec = promisify(execFile);
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
export const STEPS = ['Publish to GitHub', 'Tests on GitHub', 'Merge', 'Put live on Railway', 'Check the live site'];
const REF = 'refs/factory/release'; // keeps the prepared version from being cleaned up by git

export async function createReleaser({
  root,
  site, // { project, environment, service, url } from tools/review/site.json, or null before setup
  describe = async () => ({}), // proposal id -> { title, summary }
  record = async () => [], // proposal files with a decision, to save alongside the release
  released = async () => {},
  check = runTests, prepare = install,
  sh = async (file, args, cwd = root) => (await exec(file, args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout.trim(),
  get = async url => { const r = await fetch(url, { cache: 'no-store' }); return r.ok ? r.text() : ''; },
  pause = ms => new Promise(r => setTimeout(r, ms)),
}) {
  const home = path.join(root, '.builds');
  const file = path.join(home, 'release.json');
  const folder = path.join(home, 'release');
  await mkdir(home, { recursive: true });
  let state = {};
  try { state = JSON.parse(await readFile(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  state = { status: 'idle', included: [], history: [], ...state };
  let changed = () => {};
  let running = null;
  let changes = [];
  let preview = null;
  const git = (...args) => sh('git', args);
  const ok = (...args) => git(...args).then(() => true, () => false);
  const set = async update => { state = { ...state, ...update }; changed(); await writeFile(file, `${JSON.stringify(state, null, 2)}\n`); };
  const endPreview = () => { preview?.close(); preview = null; };
  const openPreview = async () => { endPreview(); preview = await serve(0, path.join(folder, 'public') + path.sep); };

  // Every change since the last release, newest first. A feature or fix can be left out;
  // anything that also touches the factory itself always goes in.
  async function refresh() {
    if (!state.start || !await ok('merge-base', '--is-ancestor', state.start, 'HEAD')) state.start = await git('merge-base', 'HEAD', 'origin/main');
    const log = await git('log', '--first-parent', '--format=%H%x1f%P%x1f%cI%x1f%s%x1f%b%x1e', `${state.start}..HEAD`);
    const about = await describe();
    const all = [];
    for (const entry of log.split('\x1e').map(e => e.trim()).filter(Boolean)) {
      const [sha, parents, at, subject, body] = entry.split('\x1f');
      if (state.included.includes(sha)) continue;
      const files = (await git('diff', '--name-only', `${sha}^1`, sha)).split('\n').filter(Boolean);
      const proposal = subject.match(/^Merge branch 'build\/(\d{3}-[a-z0-9-]+)'/)?.[1] ?? null;
      const game = files.some(f => f.startsWith('public/'));
      all.push({
        sha, at, proposal, files, game, merge: parents.includes(' '),
        own: body.includes('Made outside the factory.'),
        optional: game && !files.some(f => /^(tools\/(review\/|serve)|\.claude\/|\.github\/|package|CLAUDE\.md)/.test(f)),
        title: about[proposal]?.title ?? subject,
        summary: about[proposal]?.summary ?? '',
        details: proposal ? [] : body.split('\n').filter(l => l.startsWith('- ')).map(l => l.slice(2)),
      });
    }
    changes = all;
    if (state.status === 'checked' && state.head !== await git('rev-parse', 'HEAD')) {
      endPreview();
      await set({ status: 'idle' });
    }
    // The game has moved on since a check failed, so that result no longer says anything
    if (state.status === 'failed' && state.failed === 'checking' && state.tried && state.tried !== await git('rev-parse', 'HEAD')) await set({ status: 'idle', error: '' });
    changed();
  }

  async function assemble(leaveOut) {
    endPreview();
    await ok('worktree', 'remove', '--force', folder);
    await rm(folder, { recursive: true, force: true });
    await git('worktree', 'prune');
    await git('worktree', 'add', '--detach', folder, 'HEAD');
    const out = changes.filter(c => leaveOut.includes(c.sha)); // newest first, so each comes off cleanly
    for (const c of out) {
      try {
        await sh('git', ['revert', '--no-commit', ...(c.merge ? ['-m', '1'] : []), c.sha], folder);
      } catch {
        const later = changes.slice(0, changes.indexOf(c)).filter(d => d.optional && !leaveOut.includes(d.sha) && d.files.some(f => c.files.includes(f)));
        throw new Error(`“${c.title}” can’t be left out on its own, because later changes build on it.${later.length ? ` Leave these out too, or keep it in: ${later.map(d => `“${d.title}”`).join(', ')}.` : ''}`);
      }
    }
    return sh('git', ['write-tree'], folder);
  }

  // main must hold only what this page put there, or a release could undo someone's work
  async function mainIsOurs() {
    await git('fetch', '-q', 'origin', 'main');
    const expected = state.published ? await git('rev-parse', 'origin/main^{tree}') === await git('rev-parse', `${state.published}^{tree}`) : await ok('merge-base', '--is-ancestor', 'origin/main', state.start);
    if (!expected) throw new Error('GitHub has changes that aren’t in your copy, so nothing was released. Ask Claude to bring them in first.');
  }

  async function prepareRelease(leaveOut) {
    const decided = await record();
    if (decided.length) {
      await git('add', '--', ...decided);
      if (await git('diff', '--cached', '--name-only', '--', ...decided)) await git('commit', '-q', '-m', 'Record proposals and decisions', '--', ...decided);
      await refresh();
    }
    await set({ tried: await git('rev-parse', 'HEAD') });
    await mainIsOurs();
    const head = state.tried;
    const tree = await assemble(leaveOut);
    const inside = changes.filter(c => !leaveOut.includes(c.sha));
    const names = inside.filter(c => c.game).map(c => c.title).reverse();
    const title = `Release: ${names.join(', ')}`.slice(0, 200);
    const message = `${title}\n\n${inside.map(c => `- ${c.title}`).reverse().join('\n')}\n\nCo-Authored-By: Claude <noreply@anthropic.com>`;
    const version = await git('commit-tree', tree, '-p', 'origin/main', '-m', message);
    await git('update-ref', REF, version);
    await set({ activity: [{ text: 'Running every test on this version' }] });
    await prepare({ cwd: folder });
    const tests = await check({ cwd: folder, signal: new AbortController().signal });
    if (!tests.ok) throw Object.assign(new Error(`${tests.stuck ? '' : leaveOut.length ? 'The game doesn’t work properly without the changes you left out, so this mix can’t be released.\n' : 'This version failed its tests.\n'}${tests.detail}`), { stuck: tests.stuck, canFix: !leaveOut.length });
    await openPreview();
    await set({ status: 'checked', version, head, title, names, inside: inside.map(c => c.sha), proposals: inside.map(c => c.proposal).filter(Boolean), finishedAt: new Date().toISOString() });
  }

  async function until(minutes, look) {
    for (let i = 0; i < minutes * 6; i++) {
      const result = await look();
      if (result) return result;
      await pause(10000);
    }
    throw new Error(`GitHub took longer than ${minutes} minutes. Look there, then try again.`);
  }

  async function publish(sha) {
    await mainIsOurs();
    if (await git('rev-parse', `${sha}^`) !== await git('rev-parse', 'origin/main')) throw new Error('GitHub has moved on since this version was checked. Check it again.');
    const branch = `release-${sha.slice(0, 8)}`;
    await git('push', 'origin', `${sha}:refs/heads/${branch}`);
    const find = async () => JSON.parse(await sh('gh', ['pr', 'list', '--head', branch, '--base', 'main', '--state', 'open', '--json', 'number,url']));
    let [pr] = await find();
    if (!pr) {
      await sh('gh', ['pr', 'create', '--base', 'main', '--head', branch, '--title', state.title, '--body', `${state.names.map(t => `- ${t}`).join('\n')}\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)`]);
      [pr] = await find();
    }
    await set({ step: 1, link: pr.url });
    await until(15, async () => {
      const now = JSON.parse(await sh('gh', ['pr', 'view', String(pr.number), '--json', 'headRefOid,statusCheckRollup']));
      const test = now.headRefOid === sha && now.statusCheckRollup.find(c => c.name === 'test');
      if (!test || test.status !== 'COMPLETED') return false;
      if (test.conclusion !== 'SUCCESS') throw new Error('The tests failed on GitHub, so nothing was released.');
      return true;
    });
    await set({ step: 2 });
    await sh('gh', ['pr', 'merge', String(pr.number), '--merge', '--match-head-commit', sha]);
    await set({ published: sha });
  }

  async function release() {
    const sha = state.version;
    if (state.published !== sha) await publish(sha); // after a failed deploy, carry on from Railway

    await set({ step: 3 });
    const upload = await mkdtemp(path.join(os.tmpdir(), 'parkour-release-'));
    try {
      await git('archive', '-o', path.join(upload, 'game.tar'), `${sha}:public`);
      await sh('tar', ['-xf', 'game.tar'], upload);
      await rm(path.join(upload, 'game.tar'), { force: true });
      await sh('railway', ['up', '--website', '--ci', '--project', site.project, '--environment', site.environment, '--service', site.service, '--message', `Release ${sha.slice(0, 8)}`], upload);
    } finally {
      await rm(upload, { recursive: true, force: true });
    }

    await set({ step: 4 });
    const expected = await git('show', `${sha}:public/game.js`);
    let live = false;
    for (let i = 0; i < 12 && !live; i++) {
      if (i) await pause(5000);
      live = (await get(new URL('/game.js', site.url).href).catch(() => '')).trim() === expected;
    }
    if (!live) throw new Error(`Railway finished, but ${site.url} is not serving the new version yet.`);
    const at = new Date().toISOString();
    await released(state.proposals);
    endPreview();
    await set({ status: 'done', step: 5, site: site.url, finishedAt: at, leaveOut: [], included: [...state.included, ...state.inside], history: [{ at, names: state.names, sha }, ...state.history] });
    await refresh();
  }

  function begin(status, work) {
    running = (async () => {
      await set({ status, error: '', startedAt: new Date().toISOString(), finishedAt: null });
      try { await work(); } catch (e) {
        await set({ status: 'failed', failed: status, error: (e.stderr || e.message).trim().slice(0, 1200), finishedAt: new Date().toISOString(), stuck: Boolean(e.stuck), canFix: Boolean(e.canFix) });
      }
    })().finally(() => { running = null; changed(); });
  }

  if (['checking', 'running'].includes(state.status)) {
    await set({ status: 'failed', failed: state.status, error: state.status === 'running' ? 'The review page was closed during this release. Try again to carry on.' : 'The review page was closed during this check.' });
  }
  await refresh();
  if (state.status === 'checked') await openPreview();

  return {
    onChange(listener) { changed = listener; },
    refresh: async () => { if (!running) await refresh(); },
    async check(leaveOut = []) {
      if (running) fail(409, 'A release is already being worked on.');
      if (!Array.isArray(leaveOut)) fail(400, 'Invalid request.');
      if (state.published && state.version === state.published && state.status === 'failed') fail(400, 'Finish putting the last release live first: press Try again.');
      await refresh();
      if (leaveOut.some(sha => !changes.find(c => c.sha === sha && c.optional))) fail(400, 'The list of changes is out of date. Look at it again.');
      if (!changes.some(c => c.game && !leaveOut.includes(c.sha))) fail(400, 'Pick at least one change to the game.');
      await set({ leaveOut, link: '', step: -1, activity: [{ text: 'Putting this version together' }] });
      begin('checking', () => prepareRelease(leaveOut));
    },
    async release() {
      if (running) fail(409, 'A release is already being worked on.');
      if (!site) fail(400, 'Railway is not set up for this game yet. Ask Claude to set it up.');
      await refresh();
      const again = state.status === 'failed' && state.failed === 'running';
      if (state.status !== 'checked' && !again) fail(400, 'Check this version first.');
      await set({ step: 0, link: '' });
      begin('running', release);
    },
    view: () => ({ ...state, changes, waiting: changes.some(c => c.game), ready: Boolean(site), steps: STEPS, preview: preview ? `http://127.0.0.1:${preview.address().port}/` : null }),
    idle: async () => { await running; },
    close: endPreview,
  };
}
