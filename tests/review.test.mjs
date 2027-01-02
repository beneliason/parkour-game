import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { launch } from './harness.mjs';
import { load, pitchVersion, signOff } from '../tools/review/proposals.mjs';
import { start } from '../tools/review/server.mjs';

const ID = '001-test-idea';
const proposal = {
  id: ID, title: 'Test idea <img src=x onerror="window.hacked=1">', summary: 'S', problem: 'P', experience: ['One'], evidence: 'E', success: 'Yes', outOfScope: [],
  devLead: { verdict: 'build', reason: 'R', size: 'small', approach: ['A'], risks: ['K'], dependsOn: [], tests: ['T'], playtest: ['F'] },
  discussion: [{ from: 'dev-lead', text: 'D' }],
};
proposal.devLead.signedOff = pitchVersion(proposal);
let dir, server, base, browser;
const save = p => writeFile(path.join(dir, `${ID}.json`), JSON.stringify(p));
before(async () => { browser = await launch(); });
beforeEach(async () => {
  server?.closeAllConnections();
  server?.close();
  if (dir) await rm(dir, { recursive: true });
  dir = await mkdtemp(path.join(os.tmpdir(), 'proposals-'));
  await save(proposal);
  server = await start({ dir });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await browser?.close(); server?.closeAllConnections(); server?.close(); if (dir) await rm(dir, { recursive: true }); });

const post = (body, headers = {}) => new Promise((resolve, reject) => {
  const req = http.request(`${base}/api/decisions`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json', ...headers } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
  req.on('error', reject);
  req.end(JSON.stringify(body));
});

test('the files in proposals/ are valid', async () => {
  for (const p of await load()) assert.deepEqual(p.errors, [], p.id);
});

test('approving works, and editing the proposal afterwards cancels it', async () => {
  const [{ version }] = await load(dir);
  assert.equal(await post({ id: ID, version, decision: 'approved' }), 200);
  assert.equal((await load(dir))[0].status, 'approved');
  await save({ ...proposal, summary: 'Something else' });
  assert.equal((await load(dir))[0].status, 'draft');
  await signOff(ID, dir);
  const [changed] = await load(dir);
  assert.equal(changed.status, 'ready');
  assert.equal(changed.changedSinceDecision, true);
  assert.equal(await post({ id: ID, version, decision: 'approved' }), 409);
});

test('unfit or foreign decisions are refused', async () => {
  const [{ version }] = await load(dir);
  const ok = { id: ID, version, decision: 'approved' };
  assert.equal(await post({ ...ok, decision: 'rejected' }), 400);
  assert.equal(await post({ ...ok, decision: 'ship' }), 400);
  assert.equal(await post({ ...ok, id: '../package' }), 404);
  assert.equal(await post(ok, { origin: 'http://evil.example' }), 403);
  assert.equal(await post(ok, { host: 'evil.example' }), 403);
  await save({ ...proposal, devLead: null });
  const [draft] = await load(dir);
  assert.equal(draft.status, 'draft');
  assert.equal(await post({ ...ok, version: draft.version }), 400);
  await assert.rejects(readFile(path.join(dir, 'decisions.json')));
});

test('an approval without the dev lead\u2019s sign-off does not count', async () => {
  await save({ ...proposal, devLead: { ...proposal.devLead, signedOff: undefined } });
  const [{ version }] = await load(dir);
  assert.equal(await post({ id: ID, version, decision: 'approved' }), 400);
  await writeFile(path.join(dir, 'decisions.json'), JSON.stringify({ [ID]: [{ decision: 'approved', note: '', version, at: new Date().toISOString() }] }));
  assert.equal((await load(dir))[0].status, 'draft');
});

test('a revision waits for the dev lead before Ben can decide', async () => {
  await save({ ...proposal, discussion: [...proposal.discussion, { from: 'product-manager', text: 'Revised' }] });
  const [item] = await load(dir);
  assert.equal(item.status, 'draft');
  assert.equal(await post({ id: ID, version: item.version, decision: 'approved' }), 400);
});

test('the page shows a proposal and records a decision', async () => {
  const page = await browser.open();
  await page.goto(`${base}/#${ID}`, { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('#live.on') && document.querySelector('article h2'), { polling: 50, timeout: 10000 });
  assert.match(await page.$eval('article h2', e => e.textContent), /^Test idea <img/);
  assert.equal(await page.evaluate(() => window.hacked), undefined);
  const click = label => page.evaluate(t => [...document.querySelectorAll('.actions button')].find(b => b.textContent === t).click(), label);
  await click('Reject');
  assert.match(await page.$eval('#message', e => e.textContent), /Add a note/);
  await page.type('#note', 'Make it smaller');
  await click('Ask for changes');
  await page.waitForFunction(() => document.querySelector('#message').textContent.startsWith('Saved'), { polling: 50 }); // the harness freezes requestAnimationFrame
  const [item] = await load(dir);
  assert.equal(item.status, 'changes_requested');
  assert.equal(item.history[0].note, 'Make it smaller');
  assert.deepEqual(page.errors, []);
});

test('an edited proposal appears at once, without losing a half-written note', async () => {
  const page = await browser.open();
  await page.goto(`${base}/#${ID}`, { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('#live.on') && document.querySelector('#note'), { polling: 50, timeout: 10000 });
  await page.type('#note', 'Half a thou');
  const changed = { ...proposal, summary: 'Edited by an agent' };
  await save({ ...changed, devLead: { ...changed.devLead, signedOff: pitchVersion(changed) } });
  await page.waitForFunction(() => document.querySelector('.lead').textContent === 'Edited by an agent', { polling: 50, timeout: 5000 });
  await page.keyboard.type('ght');
  assert.equal(await page.$eval('#note', e => e.value), 'Half a thought');
});

test('work moves across the board as its status changes, then into Released', async () => {
  const page = await browser.open();
  await page.setViewport({ width: 1280, height: 720 });
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('#live.on') && document.querySelector('.card'), { polling: 50, timeout: 10000 });
  const columns = () => page.$$eval('.column', all => all.map(c => [...c.querySelectorAll('.card')].map(e => e.firstChild.textContent)));
  await page.evaluate(() => {
    window.like = (id, status, build) => ({ ...items[0], id, status, build: build && { activity: [], startedAt: new Date().toISOString(), ...build }, proposal: { ...items[0].proposal, title: id } });
    window.set = (...some) => { items = some; draw(); };
    outside = [{ id: 'art', name: 'Art', branch: 'art', files: [], unsaved: false }];
    release = { status: 'idle', steps: [], changes: [{ sha: 'a', title: 'A fix', game: true, optional: true, details: [], files: [] }], history: [{ at: new Date().toISOString(), names: ['Old', 'Old fix'] }], waiting: true, ready: true };
    ideas = { status: 'idle', steps: [] };
    set(like('Revise', 'changes_requested'), like('Decide', 'ready'), like('Refused', 'rejected'), like('Play', 'approved', { status: 'ready' }),
      like('Added', 'approved', { status: 'kept' }), like('Old', 'approved', { status: 'kept', released: true }));
  });
  assert.deepEqual(await columns(), [['Decide', 'Revise'], ['Art'], ['Play'], ['Added', 'A fix']]);
  assert.deepEqual(await page.$$eval('.card.turn', all => all.map(e => e.firstChild.textContent)), ['Decide', 'Art', 'Play']);
  assert.equal(await page.$eval('#count', e => e.textContent), '3 need you');
  const states = () => page.$$eval('.card', all => Object.fromEntries(all.map(e => [e.firstChild.textContent, e.querySelector('.state').textContent])));
  assert.deepEqual(await states(), { Decide: 'Needs your decision', Revise: 'Sent back for changes', Art: 'Not checked yet', Play: 'Ready for you to test', Added: 'Ready to release', 'A fix': 'Ready to release' });
  await page.evaluate(() => set(like('Move', 'approved', { status: 'building', activity: [{ text: 'Changing public/game.js' }] })));
  assert.match((await states()).Move, /^Building now \d+:\d\d$/);
  assert.match(await page.$$eval('.card', all => all.find(e => e.textContent.startsWith('Move')).querySelector('small').textContent), /Changing public/);
  const move = async build => { await page.evaluate(b => set(like('Move', 'approved', b)), build); return (await columns()).findIndex(c => c.includes('Move')); };
  assert.equal(await move({ status: 'building' }), 1);
  assert.equal(await move({ status: 'failed' }), 1);
  assert.equal(await move({ status: 'ready' }), 2);
  assert.equal(await move({ status: 'kept' }), 3);
  assert.equal(await move({ status: 'kept', released: true }), -1);
  // However much there is, nothing is pushed off the screen
  await page.evaluate(() => set(...Array.from({ length: 30 }, (_, i) => like(`Many ${i}`, 'approved', { status: 'kept' })), like('Old', 'approved', { status: 'kept', released: true })));
  assert.ok(await page.$$eval('.foot', all => all.length === 3 && all.every(e => e.getBoundingClientRect().bottom <= innerHeight)), 'the buttons stay on screen');
  // Released has its own view, holding fixes as well as features, and Back returns from an item
  const click = (where, label) => page.evaluate((w, t) => [...document.querySelectorAll(w)].find(b => b.firstChild.textContent === t).click(), where, label);
  await click('nav button', 'Released');
  assert.deepEqual(await page.$$eval('.past', all => all.map(e => e.firstChild.textContent)), ['Old', 'Old fix']);
  await click('.past', 'Old');
  assert.equal(await page.$eval('article h2', e => e.textContent), 'Old');
  assert.match(await page.$eval('.side', e => e.textContent), /All 8 steps done/);
  await page.evaluate(() => history.back());
  await page.waitForFunction(() => document.querySelector('.shipped'), { polling: 50, timeout: 5000 });
  await click('nav button', 'Board');
  assert.equal((await columns()).length, 4);
  assert.deepEqual(page.errors, []);
});

test('Ben can add a bug or feature, and live updates do not disturb his typing', async () => {
  const asked = [];
  let tell = () => {};
  const ideas = { view: () => ({ status: 'idle', steps: [], requests: asked.map((r, i) => ({ id: `r${i}`, kind: r.kind, title: r.title, text: r.note, at: new Date().toISOString(), status: 'writing', step: 0, steps: ['Product manager writes it up', 'Dev lead checks it'], startedAt: new Date().toISOString(), activity: [] })) }), onChange(f) { tell = f; }, async request(r) { asked.push(r); } };
  const own = await start({ dir, ideas });
  try {
    const page = await browser.open();
    await page.goto(`http://127.0.0.1:${own.address().port}/`, { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelector('#live.on') && document.querySelector('.foot'), { polling: 50, timeout: 10000 });
    await page.evaluate(() => [...document.querySelectorAll('.foot')].find(b => b.textContent === 'Add a request').click());
    await page.evaluate(() => document.querySelector('#kind-feature').click());
    await page.type('#title', 'Double');
    await save({ ...proposal, summary: 'Changed while typing' });
    await page.waitForFunction(() => items[0].proposal.summary === 'Changed while typing', { polling: 50, timeout: 5000 });
    await page.keyboard.type(' coins');
    await page.type('#note', 'Worth two');
    await page.evaluate(() => [...document.querySelectorAll('.actions button')].find(b => b.textContent === 'Add it').click());
    await page.waitForFunction(() => document.querySelector('.board'), { polling: 50, timeout: 5000 });
    assert.deepEqual([asked[0].kind, asked[0].title, asked[0].note], ['feature', 'Double coins', 'Worth two']);
    const card = await page.$$eval('.card', all => all.find(e => e.textContent.startsWith('Double coins')).textContent);
    assert.match(card, /Being written up/);
    await page.evaluate(() => [...document.querySelectorAll('.foot')].find(b => b.textContent === 'Add a request').click());
    assert.equal(await page.$eval('#title', e => e.value), '', 'the form starts empty again');
    assert.deepEqual(page.errors, []);
  } finally { own.closeAllConnections(); own.close(); }
});
