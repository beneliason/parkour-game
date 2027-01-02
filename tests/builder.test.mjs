// The approve-and-build flow in a throwaway repo, with a stand-in for Claude.
import { test, after, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { launch } from './harness.mjs';
import { createBuilder, describe, runTests } from '../tools/review/builder.mjs';
import { decide, load, pitchVersion } from '../tools/review/proposals.mjs';
import { start } from '../tools/review/server.mjs';

const A = '001-first';
const B = '002-second';
let root, dir, builder, server, browser;
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

function make(id) {
  const p = { id, title: `Idea ${id}`, summary: 'S', problem: 'P', experience: ['One'], evidence: 'E', success: 'Yes', outOfScope: [],
    devLead: { verdict: 'build', reason: 'R', size: 'small', approach: [], risks: [], dependsOn: [], tests: [], playtest: ['Feel'] },
    discussion: [{ from: 'dev-lead', text: 'D' }] };
  p.devLead.signedOff = pitchVersion(p);
  return p;
}
const writes = text => async ({ cwd }) => { await writeFile(path.join(cwd, 'public/index.html'), text); return { summary: 'Did it', cost: 0.5 }; };
const setup = async (options = {}) => { builder = await createBuilder({ root, dir, prepare: async () => {}, check: async () => ({ ok: true }), review: async () => ({ approved: true, notes: 'Fine', cost: 0.1 }), agent: writes('new'), ...options }); };
const approve = async id => { const { version } = (await load(dir)).find(p => p.id === id); await decide({ id, version, decision: 'approved' }, dir); };

before(async () => { browser = await launch(); });
after(() => browser?.close());
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'builder-')));
  dir = path.join(root, 'proposals');
  await mkdir(dir);
  await mkdir(path.join(root, 'public'));
  await writeFile(path.join(root, 'public/index.html'), 'old');
  await writeFile(path.join(root, '.gitignore'), '.builds/\n');
  for (const id of [A, B]) await writeFile(path.join(dir, `${id}.json`), JSON.stringify(make(id)));
  git('init', '-q', '-b', 'work');
  git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.com'); git('config', 'commit.gpgsign', 'false');
  git('add', '-A'); git('commit', '-qm', 'start');
});
afterEach(async () => { await builder?.close(); server?.closeAllConnections(); server?.close(); builder = server = null; await rm(root, { recursive: true, force: true }); });

test('an approved build stays separate until it is kept', async () => {
  await setup();
  await approve(A);
  await builder.act(A, 'start');
  await builder.idle();
  const b = builder.view(A);
  assert.equal(b.status, 'ready');
  assert.deepEqual(b.files, ['public/index.html']);
  assert.equal(await (await fetch(b.preview)).text(), 'new');
  assert.equal(await readFile(path.join(root, 'public/index.html'), 'utf8'), 'old');
  await builder.act(A, 'keep');
  assert.equal(await readFile(path.join(root, 'public/index.html'), 'utf8'), 'new');
  await builder.idle();
  assert.equal(builder.view(A).status, 'kept');
  assert.equal(builder.view(A).combined.ok, true);
  await assert.rejects(builder.act(A, 'start'), /already/);
});

test('the dev lead can send work back once, and lasting concerns reach Ben', async () => {
  const prompts = [];
  await setup({
    agent: async o => { prompts.push(o.prompt); return writes(`v${prompts.length}`)(o); },
    review: async ({ diff }) => ({ approved: false, notes: `Concern about ${diff.includes('v2') ? 'v2' : 'v1'}`, cost: 0.1 }),
  });
  await approve(A);
  await builder.act(A, 'start'); await builder.idle();
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /Concern about v1/);
  const b = builder.view(A);
  assert.equal(b.status, 'ready');
  assert.deepEqual(b.review, { approved: false, notes: 'Concern about v2' });
  assert.ok(Math.abs(b.cost - 1.2) < 1e-9);
});

test('a problem in the combined game is reported and can be checked again', async () => {
  let ok = true;
  await setup({ check: async ({ cwd }) => ({ ok: cwd !== root || ok, detail: 'clash' }) });
  await approve(A);
  await builder.act(A, 'start'); await builder.idle();
  ok = false;
  await builder.act(A, 'keep'); await builder.idle();
  assert.deepEqual(builder.view(A).combined, { ok: false, detail: 'clash' });
  ok = true;
  await builder.act(A, 'recheck'); await builder.idle();
  assert.equal(builder.view(A).combined.ok, true);
});

test('unapproved proposals are never built', async () => {
  await setup({ agent: () => assert.fail('must not run') });
  await assert.rejects(builder.act(A, 'start'), /approved/);
  await assert.rejects(builder.act('../x', 'start'), /Invalid/);
  await assert.rejects(builder.act(A, 'constructor'), /Invalid/);
});

test('failing tests or off-limits changes block a build, and a retry is told why', async () => {
  const prompts = [];
  let ok = false;
  await setup({
    check: async () => ({ ok, detail: 'level 2 broke' }),
    agent: async o => { prompts.push(o.prompt); if (prompts.length === 3) await writeFile(path.join(o.cwd, 'proposals/decisions.json'), '{}'); return writes(`v${prompts.length}`)(o); },
  });
  await approve(A);
  await builder.act(A, 'start'); await builder.idle();
  assert.equal(builder.view(A).status, 'failed');
  assert.match(builder.view(A).error, /level 2 broke/);
  ok = true;
  await builder.act(A, 'start'); await builder.idle();
  assert.match(prompts[1], /level 2 broke/);
  assert.equal(builder.view(A).status, 'ready');
  await assert.rejects(builder.act(A, 'start'), /what to fix/);
  await builder.act(A, 'start', 'Too slow'); await builder.idle();
  assert.match(prompts[2], /Too slow/);
  assert.match(builder.view(A).error, /must not touch/);
});

test('builds run one at a time, and the next waits for a verdict', async () => {
  await setup();
  await approve(A); await approve(B);
  await builder.act(A, 'start'); await builder.act(B, 'start');
  await builder.idle();
  assert.equal(builder.view(B).status, 'queued');
  assert.equal(builder.view(B).waitingFor, A);
  await builder.act(A, 'drop');
  await builder.idle();
  assert.equal(builder.view(A).status, 'dropped');
  assert.equal(builder.view(B).status, 'ready');
  assert.equal(existsSync(path.join(root, '.builds', A)), false);
});

test('a running build can be stopped', async () => {
  await setup({ agent: ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')))) });
  await approve(A);
  await builder.act(A, 'start');
  await builder.act(A, 'stop');
  assert.equal(builder.view(A).status, 'stopped');
});

test('the page follows a build without reloading', async () => {
  let task;
  let finish;
  await setup({ agent: async o => { task = o; o.progress('Reading public/game.js'); await new Promise(r => { finish = r; }); return writes('new')(o); } });
  server = await start({ dir, builder });
  await approve(A);
  const page = await browser.open();
  const shows = text => page.waitForFunction(t => document.querySelector('.side').textContent.includes(t), { polling: 50, timeout: 10000 }, text);
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('#live.on'), { polling: 50, timeout: 10000 });
  await page.evaluate(() => { window.sameVisit = true; [...document.querySelectorAll('.card')].find(b => b.textContent.startsWith('Idea 001')).click(); [...document.querySelectorAll('.actions button')].find(b => b.textContent === 'Start building').click(); });
  await shows('Reading public/game.js');
  task.progress('Changing public/game.js');
  const sent = Date.now();
  await shows('Changing public/game.js');
  assert.ok(Date.now() - sent < 1000, 'progress should arrive at once');
  finish();
  await page.waitForFunction(() => document.querySelector('a.play'), { polling: 50, timeout: 10000 });
  assert.equal(await page.evaluate(() => window.sameVisit), true);
});

test('Claude\u2019s output becomes plain progress', () => {
  const line = (name, input) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
  assert.equal(describe(line('Edit', { file_path: '/w/public/game.js' }), '/w'), 'Changing public/game.js');
  assert.equal(describe(line('Bash', { command: 'npm test' }), '/w'), 'Running tests');
  assert.equal(describe('not json', '/w'), null);
});

test('pressing Approve on the page builds the proposal', async () => {
  await setup();
  server = await start({ dir, builder });
  const page = await browser.open();
  const click = label => page.evaluate(t => [...document.querySelectorAll('.actions button')].find(b => b.textContent === t).click(), label);
  const shows = text => page.waitForFunction(t => document.querySelector('.side').textContent.includes(t), { polling: 50, timeout: 10000 }, text);
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('.card'), { polling: 50, timeout: 10000 });
  await page.evaluate(() => [...document.querySelectorAll('.card')].find(b => b.textContent.startsWith('Idea 001')).click());
  await page.waitForFunction(() => document.querySelector('.actions button'), { polling: 50, timeout: 10000 });
  await click('Approve and build');
  await page.waitForFunction(() => document.querySelector('a.play'), { polling: 50, timeout: 10000 });
  assert.match(await page.$eval('a.play', a => a.href), /^http:\/\/127\.0\.0\.1:\d+\/$/);
  await click('Approve: add to the game');
  await shows('What happens next');
  assert.match(await page.$eval('#last', e => e.textContent), /^Last completed: Added “Idea 001-first” to the game, just now$/);
  await shows('“Idea 002-second” is waiting for your decision');
  assert.equal(await readFile(path.join(root, 'public/index.html'), 'utf8'), 'new');
  assert.deepEqual(page.errors, []);
});

test('tests that get stuck are reported as stuck, not as failures', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'stuck-'));
  const script = async text => writeFile(path.join(cwd, 'package.json'), JSON.stringify({ scripts: { test: text } }));
  const signal = new AbortController().signal;
  await script("echo 'ok 1 - jumps work'; sleep 20");
  const stuck = await runTests({ cwd, signal, timeout: 1500 });
  assert.equal(stuck.stuck, true);
  assert.match(stuck.detail, /got stuck.*None had failed.*\n.*jumps work/);
  await script("echo 'ok 1 - jumps work'; echo 'not ok 2 - landing'; exit 1");
  assert.deepEqual(await runTests({ cwd, signal }), { ok: false, detail: 'not ok 2 - landing' });
  await rm(cwd, { recursive: true });
});
