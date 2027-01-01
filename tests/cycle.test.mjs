// Releasing and getting ideas, with stand-ins for GitHub and Claude.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createIdeas } from '../tools/review/ideas.mjs';
import { createOutside } from '../tools/review/outside.mjs';
import { createReleaser } from '../tools/review/release.mjs';
import { decide, load } from '../tools/review/proposals.mjs';

let root, dir;
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'cycle-')));
  dir = path.join(root, 'proposals');
  await mkdir(dir); await mkdir(path.join(root, '.builds'));
  await writeFile(path.join(root, '.gitignore'), '.builds/\n');
  await writeFile(path.join(dir, 'keep.txt'), '');
  const git = (...a) => execFileSync('git', a, { cwd: root });
  git('init', '-q', '-b', 'work'); git('config', 'user.name', 'T'); git('config', 'user.email', 't@example.com'); git('config', 'commit.gpgsign', 'false');
  git('add', '-A'); git('commit', '-qm', 'start');
});
afterEach(() => rm(root, { recursive: true, force: true }));

const run = (args, cwd = root) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
async function commit(files, message, branch) {
  if (branch) run(['switch', '-qc', branch]);
  for (const [name, text] of Object.entries(files)) { await mkdir(path.dirname(path.join(root, name)), { recursive: true }); await writeFile(path.join(root, name), text); }
  run(['add', '-A']); run(['commit', '-qm', message]);
  if (branch) { run(['switch', '-q', 'work']); run(['merge', '-q', '--no-ff', '--no-edit', branch]); }
  return run(['rev-parse', 'HEAD']);
}
// A repo with one always-included change, two separate features, and a fix on top of the second
async function world({ passes = async () => true, githubTest = 'SUCCESS', deploy = () => true, serves = true } = {}) {
  const origin = path.join(root, '.builds/origin.git');
  run(['init', '-q', '--bare', origin]);
  run(['remote', 'add', 'origin', origin]); run(['push', '-q', 'origin', 'work:main']); run(['fetch', '-q', 'origin']);
  await commit({ 'public/game.js': 'base\n', 'tools/review/x': '1' }, 'Foundation');
  const a = await commit({ 'public/a.js': 'a\n' }, 'A', 'build/001-a');
  const b = await commit({ 'public/b.js': 'b1\n' }, 'B', 'build/002-b');
  const fix = await commit({ 'public/b.js': 'b2\n' }, 'Fix B\n\n- Better b');
  const calls = [];
  const done = [];
  let uploaded = null;
  let pr = null;
  const sh = async (file, args, cwd = root) => {
    const line = [file, ...args].join(' ');
    if (file === 'git') return run(args, cwd);
    if (file === 'tar') { execFileSync(file, args, { cwd }); return ''; }
    calls.push(line);
    if (line.startsWith('gh pr create')) { pr = { number: 7, url: 'https://github.com/x/pull/7', branch: args[args.indexOf('--head') + 1] }; return ''; }
    if (line.startsWith('gh pr list')) return JSON.stringify(pr ? [pr] : []);
    if (line.startsWith('gh pr view')) return JSON.stringify({ headRefOid: run(['ls-remote', 'origin', pr.branch]).split('\t')[0], statusCheckRollup: [{ name: 'test', status: 'COMPLETED', conclusion: githubTest }] });
    if (line.startsWith('gh pr merge')) { run(['push', '-q', 'origin', `${args.at(-1)}:main`]); pr = null; return ''; }
    if (file === 'railway') {
      if (!deploy()) throw new Error('deploy failed');
      uploaded = (await readdir(cwd)).sort();
      return '';
    }
    throw new Error(`unexpected: ${line}`);
  };
  const r = await createReleaser({
    root, sh, site: { project: 'p1', environment: 'production', service: 'game', url: 'https://game.example' },
    describe: async () => ({ '001-a': { title: 'Feature A', summary: 'Does A' } }),
    released: async ids => { done.push(...ids); }, prepare: async () => {}, pause: async () => {},
    check: async ({ cwd }) => ({ ok: await passes(cwd), detail: 'a test' }), get: async () => (serves ? 'base' : 'old'),
  });
  return { r, a, b, fix, calls, done, uploaded: () => uploaded, main: () => run(['ls-tree', '-r', '--name-only', run(['ls-remote', 'origin', 'main']).split('\t')[0]]) };
}

test('the release page lists every change and which can be left out', async () => {
  const { r } = await world();
  assert.deepEqual(r.view().changes.map(c => [c.title, c.optional]), [['Fix B', true], ["Merge branch 'build/002-b' into work", true], ['Feature A', true], ['Foundation', false]]);
  assert.deepEqual(r.view().changes[0].details, ['Better b']);
  r.close();
});

test('only the chosen changes are published, and the rest wait for next time', async () => {
  const { r, a, calls, done, uploaded, main } = await world();
  await assert.rejects(r.release(), /Check this version first/);
  await r.check([a]); await r.idle();
  assert.equal(r.view().status, 'checked', r.view().error);
  assert.equal(await (await fetch(`${r.view().preview}b.js`)).text(), 'b2\n');
  assert.equal((await fetch(`${r.view().preview}a.js`)).status, 404);
  assert.deepEqual(calls, [], 'checking must not publish anything');

  await r.release(); await r.idle();
  assert.equal(r.view().status, 'done', r.view().error);
  assert.deepEqual(uploaded(), ['b.js', 'game.js']);
  assert.ok(!main().includes('a.js'));
  assert.deepEqual(done, ['002-b']);
  assert.deepEqual(r.view().changes.map(c => c.title), ['Feature A']);

  await r.check([]); await r.idle();
  await r.release(); await r.idle();
  assert.equal(r.view().status, 'done', r.view().error);
  assert.deepEqual(uploaded(), ['a.js', 'b.js', 'game.js']);
  assert.ok(main().includes('a.js'));
  assert.equal(r.view().waiting, false);
  assert.equal(r.view().history.length, 2);
});

test('a change that others build on cannot be left out alone', async () => {
  const { r, b, fix } = await world();
  await r.check([b]); await r.idle();
  assert.equal(r.view().status, 'failed');
  assert.match(r.view().error, /can’t be left out on its own.*“Fix B”/);
  await r.check([b, fix]); await r.idle();
  assert.equal(r.view().status, 'checked', r.view().error);
  r.close();
});

test('a mix that fails its tests, or a change made after the check, cannot be released', async () => {
  const { r, a, calls } = await world({ passes: async cwd => (await readdir(path.join(cwd, 'public'))).includes('a.js') });
  await r.check([a]); await r.idle();
  assert.match(r.view().error, /without the changes you left out/);
  await assert.rejects(r.release(), /Check this version first/);
  await r.check([]); await r.idle();
  assert.equal(r.view().status, 'checked');
  await commit({ 'public/c.js': 'c' }, 'C');
  await assert.rejects(r.release(), /Check this version first/);
  await assert.rejects(r.check(['nonsense']), /out of date/);
  assert.deepEqual(calls, []);
});

test('failing tests on GitHub stop a release before it goes live', async () => {
  const { r, calls, done } = await world({ githubTest: 'FAILURE' });
  await r.check([]); await r.idle(); await r.release(); await r.idle();
  assert.equal(r.view().status, 'failed');
  assert.ok(!calls.some(c => /^gh pr merge|^railway/.test(c)));
  assert.deepEqual(done, []);
  r.close();
});

test('after a failed deploy, trying again carries on from Railway', async () => {
  let works = false;
  const { r, calls, done } = await world({ deploy: () => works });
  await r.check([]); await r.idle(); await r.release(); await r.idle();
  assert.equal(r.view().status, 'failed');
  works = true;
  calls.length = 0;
  await r.release(); await r.idle();
  assert.equal(r.view().status, 'done', r.view().error);
  assert.ok(calls.every(c => c.startsWith('railway')));
  assert.deepEqual(done.sort(), ['001-a', '002-b']);
});

test('an old live site is not reported as released', async () => {
  const { r, done } = await world({ serves: false });
  await r.check([]); await r.idle(); await r.release(); await r.idle();
  assert.match(r.view().error, /not serving the new version/);
  assert.deepEqual(done, []);
  r.close();
});

test('someone else’s work on GitHub is never overwritten', async () => {
  const { r, calls } = await world();
  const other = run(['commit-tree', 'origin/main^{tree}', '-p', 'origin/main', '-m', 'Elsewhere']);
  run(['push', '-q', 'origin', `${other}:main`]);
  await r.check([]); await r.idle();
  assert.match(r.view().error, /aren’t in your copy/);
  assert.deepEqual(calls, []);
});

const pitch = id => ({ id, title: 'T', summary: 'S', problem: 'P', experience: ['x'], evidence: 'E', success: 'Y', outOfScope: [], devLead: null, discussion: [] });
function team(log) {
  return async ({ cwd, prompt }) => {
    log.push(prompt);
    const file = path.join(cwd, 'proposals/001-new.json');
    const lead = prompt.includes('dev-lead.md');
    const p = log.length === 1 && !prompt.includes('Revise') ? pitch('001-new') : JSON.parse(await readFile(file, 'utf8'));
    if (lead) { p.devLead = { verdict: 'build', reason: 'R', size: 'small', approach: [], risks: [], dependsOn: [], tests: [], playtest: [] }; p.discussion.push({ from: 'dev-lead', text: 'D' }); }
    else { p.summary += '!'; p.discussion.push({ from: 'product-manager', text: 'M' }); }
    await writeFile(file, JSON.stringify(p));
    await writeFile(path.join(cwd, 'stray.txt'), 'x');
    return { cost: 1 };
  };
}

test('ideas arrive only after the dev lead’s final word, and nothing else comes with them', async () => {
  const log = [];
  const ideas = createIdeas({ root, dir, agent: team(log) });
  await ideas.start('speed'); await ideas.idle();
  assert.equal(ideas.view().status, 'done', ideas.view().error);
  assert.equal(log.length, 4);
  assert.match(log[0], /speed/);
  const [p] = await load(dir);
  assert.equal(p.status, 'ready');
  await assert.rejects(readFile(path.join(root, 'stray.txt')));

  await decide({ id: p.id, version: p.version, decision: 'changes_requested', note: 'Make it bolder' }, dir);
  log.length = 0;
  await ideas.start(); await ideas.idle();
  assert.match(log[0], /Revise only these/);
  assert.match(log[0], /Make it bolder/);
  assert.equal((await load(dir))[0].status, 'ready');
});

async function copy(files) { // a separate working copy with unsaved work
  const cwd = path.join(root, '.builds/art');
  run(['worktree', 'add', '-q', '-b', 'art', cwd]);
  await mkdir(path.join(cwd, 'public'), { recursive: true });
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(cwd, name), text);
  return cwd;
}
const opened = (options = {}) => createOutside({ root, prepare: async () => {}, check: async () => ({ ok: true }), ...options });

test('work in another copy is found, tested with the latest game, and added only on approval', async () => {
  await copy({ 'public/art.txt': 'art' });
  await commit({ 'public/game.js': 'newer' }, 'Newer game');
  const o = await opened();
  assert.deepEqual(o.view().map(v => [v.id, v.unsaved, v.files]), [['art', true, ['public/art.txt']]]);
  await assert.rejects(o.add('art', 'Art'), /Check these changes first/);
  await assert.rejects(o.check('art', ' '), /short name/);
  await o.check('art', 'New art'); await o.idle();
  assert.equal(o.view()[0].status, 'ready', o.view()[0].error);
  assert.equal(await (await fetch(`${o.view()[0].preview}game.js`)).text(), 'newer');
  await assert.rejects(readFile(path.join(root, 'public/art.txt')));
  await o.add('art', 'New art');
  assert.equal(await readFile(path.join(root, 'public/art.txt'), 'utf8'), 'art');
  assert.equal(run(['log', '-1', '--format=%s']), 'New art');
  assert.deepEqual(o.view(), []);
  o.close();
});

test('edits after the check, clashes and failing tests stop work being added', async () => {
  const cwd = await copy({ 'public/art.txt': 'art' });
  let ok = false;
  const o = await opened({ check: async () => ({ ok, detail: 'broke' }) });
  await o.check('art', 'Art'); await o.idle();
  assert.match(o.view()[0].error, /broke/);
  ok = true;
  await o.check('art', 'Art'); await o.idle();
  await writeFile(path.join(cwd, 'public/art.txt'), 'later edit');
  await assert.rejects(o.add('art', 'Art'), /Check these changes first/);
  await commit({ 'public/art.txt': 'other' }, 'Clash');
  await o.check('art', 'Art'); await o.idle();
  assert.match(o.view()[0].error, /Your work is safe/);
  assert.equal(await readFile(path.join(cwd, 'public/art.txt'), 'utf8'), 'later edit');
  o.close();
});

test('edits in the main folder can be added, but never proposals or private files', async () => {
  await writeFile(path.join(root, '.gitignore'), '.builds/\n.env\n');
  await writeFile(path.join(root, '.env'), 'SECRET=1');
  await writeFile(path.join(dir, '009-x.json'), '{}');
  const o = await opened();
  assert.deepEqual(o.view()[0].files, ['.gitignore']);
  await o.add('main-folder', 'Ignore private settings'); await o.idle();
  assert.deepEqual(run(['show', '--name-only', '--format=']).split('\n'), ['.gitignore']);
  assert.deepEqual(o.view(), []);
  await writeFile(path.join(root, 'server.key'), 'x');
  await assert.rejects(o.add('main-folder', 'Oops'), /private file/);
});
