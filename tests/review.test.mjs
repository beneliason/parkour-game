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
  await page.goto(base, { waitUntil: 'load' });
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
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('#live.on') && document.querySelector('#note'), { polling: 50, timeout: 10000 });
  await page.type('#note', 'Half a thou');
  const changed = { ...proposal, summary: 'Edited by an agent' };
  await save({ ...changed, devLead: { ...changed.devLead, signedOff: pitchVersion(changed) } });
  await page.waitForFunction(() => document.querySelector('.lead').textContent === 'Edited by an agent', { polling: 50, timeout: 5000 });
  await page.keyboard.type('ght');
  assert.equal(await page.$eval('#note', e => e.value), 'Half a thought');
});
