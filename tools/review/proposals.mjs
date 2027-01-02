// Proposal files: format, checks and status. Shared by the review page and the agents.
//
// proposals/NNN-short-name.json
// {
//   "id": "001-short-name",            same as the file name
//   "title": "...",
//   "request": "bug" | "feature",     only if Ben asked for it himself; written by the review page
//   "summary": "...",                  one sentence: what the player gets
//   "problem": "...",                  what is wrong or missing today
//   "experience": ["..."],             what the player sees and does, in order
//   "evidence": "...",                 what the game shows, and what is assumed
//   "success": "...",                  how Ben can tell it worked
//   "outOfScope": ["..."],
//   "devLead": null | {
//     "verdict": "build" | "build_with_changes" | "not_yet",
//     "reason": "...",                 why, in a sentence or two
//     "size": "small" | "medium" | "large",
//     "approach": ["..."],             build steps naming real files and functions
//     "risks": ["..."],
//     "dependsOn": ["..."],            bugs or proposals that must come first
//     "tests": ["..."],                what automated tests must prove
//     "playtest": ["..."],             what only a person can judge
//     "signedOff": "..."               written by --sign-off, never by hand
//   },
//   "discussion": [{ "from": "product-manager" | "dev-lead", "text": "..." }]
// }
import { createHash } from 'node:crypto';
import { readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_DIR = fileURLToPath(new URL('../../proposals/', import.meta.url));
export const DECISIONS = ['approved', 'changes_requested', 'rejected'];

const text = v => typeof v === 'string' && v.trim() !== '';
const list = v => Array.isArray(v) && v.every(text);

export function problems(p, id) {
  const out = [];
  const need = (ok, message) => { if (!ok) out.push(message); };
  if (!p || typeof p !== 'object' || Array.isArray(p)) return ['not a JSON object'];
  need(p.id === id, `id must be "${id}"`);
  for (const k of ['title', 'summary', 'problem', 'evidence', 'success']) need(text(p[k]), `${k} must be text`);
  for (const k of ['experience', 'outOfScope']) need(list(p[k]), `${k} must be a list of text`);
  need(Array.isArray(p.discussion) && p.discussion.every(d => ['product-manager', 'dev-lead'].includes(d?.from) && text(d?.text)),
    'discussion entries need from and text');
  if (p.devLead !== null) {
    const d = p.devLead ?? {};
    need(['build', 'build_with_changes', 'not_yet'].includes(d.verdict), 'devLead.verdict is not valid');
    need(['small', 'medium', 'large'].includes(d.size), 'devLead.size is not valid');
    need(text(d.reason), 'devLead.reason must be text');
    for (const k of ['approach', 'risks', 'dependsOn', 'tests', 'playtest']) need(list(d[k]), `devLead.${k} must be a list of text`);
  }
  return out;
}

const hash = s => createHash('sha256').update(s).digest('hex').slice(0, 16);

async function readDecisions(dir) {
  try {
    return JSON.parse(await readFile(path.join(dir, 'decisions.json'), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Error(`proposals/decisions.json could not be read: ${e.message}`);
  }
}

// The dev lead signs off one exact pitch. Any change to it, or a later reply from the
// product manager, sends the proposal back to them before Ben can decide.
export const pitchVersion = ({ devLead, discussion, ...pitch }) => hash(JSON.stringify(pitch));
const assessed = p => p.devLead?.signedOff === pitchVersion(p) && p.discussion.at(-1)?.from === 'dev-lead';

export async function signOff(id, dir = DEFAULT_DIR) {
  const item = (await load(dir)).find(p => p.id === id);
  if (!item) throw new Error(`No proposal called ${id}`);
  if (item.errors.length) throw new Error(`${id} needs fixing first: ${item.errors.join('; ')}`);
  const p = item.proposal;
  if (!p.devLead || p.discussion.at(-1)?.from !== 'dev-lead') throw new Error(`${id} needs a devLead section and a final dev-lead discussion entry first`);
  p.devLead.signedOff = pitchVersion(p);
  await writeFile(path.join(dir, `${id}.json`), `${JSON.stringify(p, null, 2)}\n`);
}

// Status: draft (waiting for the dev lead), ready, approved, changes_requested, rejected, invalid.
// A decision covers the exact text Ben saw. If the file changes, it needs a new one.
export async function load(dir = DEFAULT_DIR) {
  const decisions = await readDecisions(dir);
  const files = (await readdir(dir)).filter(f => /^\d{3}-[a-z0-9-]+\.json$/.test(f)).sort();
  return Promise.all(files.map(async file => {
    const id = file.slice(0, -5);
    const raw = await readFile(path.join(dir, file), 'utf8');
    const version = hash(raw);
    const history = decisions[id] ?? [];
    const last = history.at(-1);
    let proposal = null;
    let errors;
    try { proposal = JSON.parse(raw); errors = problems(proposal, id); } catch (e) { errors = [e.message]; }
    let status = 'ready';
    if (errors.length) status = 'invalid';
    else if (!assessed(proposal)) status = 'draft';
    else if (last?.version === version) status = last.decision;
    return { id, version, status, errors, history, changedSinceDecision: Boolean(last && last.version !== version), proposal: errors.length ? null : proposal };
  }));
}

let queue = Promise.resolve();
export function decide(input, dir = DEFAULT_DIR) {
  const run = queue.then(() => record(input, dir));
  queue = run.catch(() => {});
  return run;
}

async function record({ id, version, decision, note = '' }, dir) {
  const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
  if (!DECISIONS.includes(decision)) fail(400, 'Unknown decision.');
  if (typeof note !== 'string' || note.length > 5000) fail(400, 'The note must be under 5,000 characters.');
  if (decision !== 'approved' && !note.trim()) fail(400, 'Add a note so the product manager knows why.');
  const item = (await load(dir)).find(p => p.id === id);
  if (!item) fail(404, 'That proposal no longer exists.');
  if (item.version !== version) fail(409, 'This proposal changed while you were reading it. Read the new version, then decide.');
  if (item.status === 'invalid' || !assessed(item.proposal)) fail(400, 'The dev lead has not assessed the latest version yet.');
  const all = await readDecisions(dir);
  (all[id] ??= []).push({ decision, note: note.trim(), version, at: new Date().toISOString() });
  const target = path.join(dir, 'decisions.json');
  await writeFile(`${target}.tmp`, `${JSON.stringify(all, null, 2)}\n`);
  await rename(`${target}.tmp`, target);
}
