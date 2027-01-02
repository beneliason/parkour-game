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

test('several changes are checked at once, and adding one rechecks the others by itself', async () => {
  for (const name of ['one', 'two', 'three', 'four']) {
    const cwd = path.join(root, '.builds', name);
    run(['worktree', 'add', '-q', '-b', name, cwd]);
    await mkdir(path.join(cwd, 'public'), { recursive: true });
    await writeFile(path.join(cwd, 'public', `${name}.txt`), name);
    if (name === 'four') continue; // unfinished: left alone
    run(['-C', cwd, 'add', '-A']);
    run(['-C', cwd, 'commit', '-qm', `Add ${name}`]);
  }
  let now = 0;
  let most = 0;
  let checks = 0;
  let open;
  let gate;
  const hold = () => { gate = new Promise(r => { open = r; }); };
  hold();
  const o = await opened({ check: async () => { checks++; most = Math.max(most, ++now); await gate; now--; return { ok: true }; } });
  const status = id => o.view().find(v => v.id === id)?.status;
  await o.checkAll();
  await assert.rejects(o.check('one'), /already being checked/);
  open();
  await o.idle();
  assert.equal(most, 2);
  assert.deepEqual(['one', 'two', 'three', 'four'].map(status), ['ready', 'ready', 'ready', undefined]);
  hold();
  await o.add('one', 'Add one');
  await assert.rejects(o.add('two', 'Add two'), /Check these changes first/);
  open();
  await o.idle();
  assert.equal(checks, 5);
  assert.deepEqual(['two', 'three', 'four'].map(status), ['ready', 'ready', undefined]);
  assert.equal(await (await fetch(`${o.view().find(v => v.id === 'two').preview}one.txt`)).text(), 'one');
  o.close();
});

test('Claude settles a clash in a temporary copy, and a bad result never reaches the work', async () => {
  const cwd = await copy({ 'public/art.txt': 'mine\n' });
  run(['-C', cwd, 'add', '-A']);
  run(['-C', cwd, 'commit', '-qm', 'Art']);
  await commit({ 'public/art.txt': 'theirs\n' }, 'Clash');
  const before = run(['rev-parse', 'art']);
  let answer = async () => {};
  let seen;
  let ok = true;
  const o = await opened({ check: async () => ({ ok, detail: 'broke' }), agent: async task => { seen = task; await answer(task); return { summary: 'Kept both', cost: 0 }; } });
  const item = () => o.view().find(v => v.id === 'art');
  const art = () => readFile(path.join(cwd, 'public/art.txt'), 'utf8');
  const attempt = async () => { await o.fix('art'); await o.idle(); return item(); };
  await assert.rejects(o.fix('art'), /nothing here/);
  await o.check('art'); await o.idle();
  assert.equal(item().canFix, 'clash');

  assert.match((await attempt()).error, /didn.t finish/); // left the markers in
  answer = async ({ cwd: c }) => { await writeFile(path.join(c, 'public/art.txt'), 'both\n'); await mkdir(path.join(c, 'tools/review'), { recursive: true }); await writeFile(path.join(c, 'tools/review/new.txt'), 'x'); };
  assert.match((await attempt()).error, /shouldn.t have/);
  answer = ({ cwd: c }) => writeFile(path.join(c, 'public/art.txt'), 'both\n');
  answer = (good => async task => { o.stop('art'); await good(task); })(answer);
  await o.check('art'); await o.idle();
  assert.match((await attempt()).error, /Stopped/);
  answer = ({ cwd: c }) => writeFile(path.join(c, 'public/art.txt'), 'both\n');
  ok = false;
  assert.match((await attempt()).error, /broke/);
  assert.equal(run(['rev-parse', 'art']), before);
  assert.equal(await art(), 'mine\n');

  ok = true;
  await o.check('art'); await o.idle();
  assert.equal((await attempt()).status, 'ready', item().error);
  assert.match(seen.prompt, /- public\/art\.txt/);
  assert.notEqual(seen.cwd, cwd);
  assert.equal(item().summary, 'Kept both');
  assert.equal(await art(), 'both\n');
  assert.equal(await readFile(path.join(root, 'public/art.txt'), 'utf8'), 'theirs\n');
  assert.ok(!run(['worktree', 'list']).includes('combine-art'));
  await o.add('art', 'Art');
  assert.equal(await readFile(path.join(root, 'public/art.txt'), 'utf8'), 'both\n');
  o.close();
});

test('a failed release check can be fixed by Claude, and the old result is dropped once the fix is in', async () => {
  const { r } = await world({ passes: async cwd => (await readFile(path.join(cwd, 'public/game.js'), 'utf8')) === 'fixed\n' });
  await r.check([]); await r.idle();
  assert.equal(r.view().canFix, true);
  const passes = async ({ cwd }) => ({ ok: (await readFile(path.join(cwd, 'public/game.js'), 'utf8')) === 'fixed\n', detail: 'a test' });
  const o = await opened({ check: passes, agent: async ({ cwd }) => { await writeFile(path.join(cwd, 'public/game.js'), 'fixed\n'); return { summary: 'Done' }; } });
  await o.fixGame(r.view().error, () => assert.fail('the tests were really failing'));
  await o.idle();
  const [item] = o.view();
  assert.deepEqual([item.id, item.name, item.status], ['fix-release', 'Fix the failing release check', 'ready'], item.error);
  assert.equal(await readFile(path.join(root, 'public/game.js'), 'utf8'), 'base\n');
  await assert.rejects(o.fixGame('x'), /already on the board/);
  await r.refresh();
  assert.equal(r.view().status, 'failed');
  await o.add('fix-release', item.name);
  await r.refresh();
  assert.equal(r.view().status, 'idle');
  await r.check([]); await r.idle();
  assert.equal(r.view().status, 'checked', r.view().error);
  o.close(); r.close();
});

test('if the tests pass after all, Claude is not used and the release is checked again', async () => {
  let asked = 0;
  let passed = 0;
  const o = await opened({ agent: async () => { asked++; return { summary: '' }; } });
  await o.fixGame('The tests got stuck', () => { passed++; });
  await o.idle();
  assert.deepEqual([asked, passed, o.view().length], [0, 1, 0]);
  await o.fixGame('Again', () => { passed++; });
  await o.idle();
  assert.equal(passed, 2);
  o.close();
});

// Writes up each request as the next free proposal number
function writer(log, { hold = async () => {} } = {}) {
  return async task => {
    log.push(task.prompt);
    await hold(task);
    const all = path.join(task.cwd, 'proposals');
    const names = (await readdir(all)).filter(f => /^\d{3}/.test(f)).sort();
    if (!task.prompt.includes('dev-lead.md')) {
      const id = `${String(names.length + 1).padStart(3, '0')}-asked`;
      await writeFile(path.join(all, `${id}.json`), JSON.stringify(pitch(id)));
    } else {
      const file = path.join(all, names.at(-1));
      const p = JSON.parse(await readFile(file, 'utf8'));
      p.devLead = { verdict: 'build', reason: 'R', size: 'small', approach: [], risks: [], dependsOn: [], tests: [], playtest: [] };
      p.discussion.push({ from: 'dev-lead', text: 'D' });
      await writeFile(file, JSON.stringify(p));
    }
    return { cost: 1 };
  };
}

test('bugs and features Ben asks for are written up in turn, checked by the dev lead, and left for him to decide', async () => {
  const log = [];
  const ideas = createIdeas({ root, dir, agent: writer(log) });
  await assert.rejects(ideas.request({ kind: 'idea', title: 'x' }), /bug or feature/);
  await assert.rejects(ideas.request({ kind: 'bug', title: ' ' }), /short title/);
  await ideas.request({ kind: 'bug', title: 'Stuck in the wall', note: 'On level 2 I get stuck' });
  await ideas.request({ kind: 'feature', title: 'A double coin' });
  assert.deepEqual(ideas.view().requests.map(r => r.status), ['writing', 'waiting']);
  await assert.rejects(ideas.start(), /writing up a request/);
  await ideas.idle();
  assert.deepEqual(ideas.view().requests, []);
  assert.equal(log.length, 4);
  assert.match(log[0], /bug to be fixed[\s\S]*Stuck in the wall[\s\S]*On level 2 I get stuck/);
  assert.match(log[2], /feature[\s\S]*A double coin/);
  const all = await load(dir);
  assert.deepEqual(all.map(p => [p.status, p.proposal.request]), [['ready', 'bug'], ['ready', 'feature']]);
});

test('a request is never lost: it survives a failure, a stop and closing the page', async () => {
  const log = [];
  let hold = async () => { throw new Error('no connection'); };
  const agent = writer(log, { hold: task => hold(task) });
  const ideas = createIdeas({ root, dir, agent });
  await ideas.request({ kind: 'bug', title: 'Stuck' }); await ideas.idle();
  const [{ id, status, error }] = ideas.view().requests;
  assert.deepEqual([status, error], ['failed', 'no connection']);

  hold = ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const started = () => new Promise(r => { const n = log.length; const t = setInterval(() => { if (log.length > n) { clearInterval(t); r(); } }, 5); });
  let wait = started();
  await ideas.retry(id); await wait;
  await ideas.stopRequest(id);
  assert.equal(ideas.view().requests[0].error, 'You stopped this.');
  wait = started();
  await ideas.retry(id); await wait;
  await ideas.close();

  hold = async () => {};
  const reopened = createIdeas({ root, dir, agent });
  assert.deepEqual(reopened.view().requests.map(r => [r.title, r.status]), [['Stuck', 'waiting']]);
  reopened.resume(); await reopened.idle();
  assert.equal((await load(dir))[0].status, 'ready');
  assert.deepEqual(reopened.view().requests, []);
  assert.equal(await readFile(path.join(root, '.builds/requests.json'), 'utf8'), '[]\n');
});
