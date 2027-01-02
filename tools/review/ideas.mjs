// Runs the product manager and dev lead from the review page. Either they come up with ideas (pitch,
// challenge, answer, final word), or they write up a bug or feature Ben asked for (write, check).
// They work in a separate copy. Only finished, signed-off proposals come back.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { runClaude } from './builder.mjs';
import { load, signOff } from './proposals.mjs';

const run = promisify(execFile);
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
export const STEPS = ['Product manager writes', 'Dev lead challenges', 'Product manager answers', 'Dev lead’s final word'];
export const REQUEST_STEPS = ['Product manager writes it up', 'Dev lead checks it against the code'];

const requestTask = r => `Ben asked for this ${r.kind === 'bug' ? 'bug to be fixed' : 'feature'}. Write exactly one new proposal for it, and nothing else. It is his request, so do not replace it with a different idea or add to it. Keep his meaning, and list anything he may expect that you left out in outOfScope.
${r.kind === 'bug' ? 'For a bug: `problem` is what goes wrong and when, `experience` is what happens instead once it is fixed, and `success` is how Ben can see that it is gone. Look for the cause in the code and put what you found in `evidence`. If you cannot find it, say so plainly: do not guess.' : 'If something like it exists already, or it clashes with a goal in PRODUCT.md, say so in `evidence`.'}

His request:
<request>
${r.title}

${r.text}
</request>`;

export function createIdeas({ root, dir, agent = runClaude }) {
  const copy = path.join(root, '.builds', 'ideas');
  const theirs = path.join(copy, 'proposals');
  const file = path.join(root, '.builds', 'requests.json');
  let state = { status: 'idle' };
  let requests = []; // { id, kind, title, text, at, status: waiting | writing | failed, error }
  try { requests = JSON.parse(readFileSync(file, 'utf8')).map(r => (r.status === 'writing' ? { ...r, status: 'waiting' } : r)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const live = {}; // what the request being written is doing now; not worth saving
  let changed = () => {};
  let current = null; // one job at a time: ideas, or one request
  let closing = false;
  const set = changes => { state = { ...state, ...changes }; changed(); };
  const git = args => run('git', args, { cwd: root });
  const clean = async () => { await git(['worktree', 'remove', '--force', copy]).catch(() => {}); await rm(copy, { recursive: true, force: true }); await git(['worktree', 'prune']); };

  let writing = Promise.resolve();
  const save = () => (writing = writing.catch(() => {}).then(async () => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(`${file}.tmp`, `${JSON.stringify(requests, null, 2)}\n`);
    await rename(`${file}.tmp`, file);
  }));
  const update = async (id, changes) => { requests = requests.map(r => (r.id === id ? { ...r, ...changes } : r)); changed(); await save(); };

  // Takes turns until every step is done, then brings back the finished proposals
  async function team({ before, task, steps, revise = [], most, request, signal, report }) {
    await clean();
    await git(['worktree', 'add', '--detach', copy, 'HEAD']);
    await rm(theirs, { recursive: true, force: true });
    await cp(dir, theirs, { recursive: true });

    const known = new Set(before.map(p => p.id));
    const targets = async () => (await load(theirs)).filter(p => (revise.length ? revise.includes(p.id) : !known.has(p.id)));
    const overview = before.map(p => `${p.id}: ${p.status}${p.history.at(-1)?.note ? ` - Ben's note: ${p.history.at(-1).note}` : ''}${p.proposal ? '' : ' (broken file)'}`).join('\n') || 'none yet';
    let activity = [];
    let cost = 0;
    for (let i = 0; i < steps.length; i++) {
      signal.throwIfAborted();
      report({ step: i, activity: activity = [] });
      const role = i % 2 ? 'dev-lead' : 'product-manager';
      const found = await targets();
      const names = found.map(p => p.id).join(', ');
      const errors = found.flatMap(p => p.errors.map(e => `${p.id}: ${e}`));
      const final = i === steps.length - 1;
      const instruction = i === 0 ? task
        : request ? `Assess ${names}. Ben asked for this himself, so judge how to do it well, not whether it was a good idea. If it can't work or the bug isn't real, say so plainly in your verdict. Fill in devLead and add a discussion entry. This is your only look, so correct anything in the text that the code shows to be wrong.`
        : final ? `Take your final look at ${names}. Rewrite devLead to match the current text and add a final discussion entry.`
        : i === 1 ? `Assess ${names}. Fill in devLead and add a discussion entry.`
        : `Answer the dev lead on ${names}. Change only those files.`;
      const reply = await agent({
        cwd: copy, mode: 'write', signal, progress: text => report({ activity: activity = [...activity, { text }].slice(-4) }),
        prompt: `Read .claude/agents/${role}.md and follow it${request ? ', except where the task below says otherwise' : ''}. You cannot run commands here: the checks and sign-off it mentions are run for you, and each proposal's status is listed below.\n\n${instruction}\n\nThe review page does not scroll, so be concise: at most five experience steps, two or three sentences per text field, and short list items.\n${errors.length ? `\nFix these format problems:\n${errors.join('\n')}\n` : ''}\nCurrent proposals:\n${overview}\n`,
      });
      report({ cost: cost += reply.cost ?? 0 });
      if (!(await targets()).length) throw new Error(request ? 'The product manager did not write it up.' : 'The product manager did not write any proposals.');
    }
    signal.throwIfAborted();

    const finished = (await targets()).slice(0, most);
    for (const { id } of finished) {
      if (request) { // so the card and the builder know it came from Ben
        const target = path.join(theirs, `${id}.json`);
        await writeFile(target, `${JSON.stringify({ ...JSON.parse(await readFile(target, 'utf8')), request: request.kind }, null, 2)}\n`);
      }
      await signOff(id, theirs);
    }
    for (const { id } of finished) {
      const now = (await load(dir)).find(p => p.id === id);
      const then = before.find(p => p.id === id);
      if (now?.version !== then?.version) throw new Error(`${id} was edited while this was running, so it was left alone.`);
      await writeFile(path.join(dir, `${id}.json`), await readFile(path.join(theirs, `${id}.json`)));
    }
    return finished.map(p => p.id);
  }

  async function work(theme, signal) {
    const before = await load(dir);
    const revise = before.filter(p => p.status === 'changes_requested').map(p => p.id);
    const task = revise.length ? `Revise only these proposals to act on Ben's notes: ${revise.join(', ')}.` : `Write exactly two new proposals.${theme ? ` Ben asked for this theme: ${theme}` : ''}`;
    return team({ before, task, steps: STEPS, revise, most: 3, signal, report: set });
  }

  // Requests are written up one after another, whenever nobody is busy
  function next() {
    const r = requests.find(x => x.status === 'waiting');
    if (current || closing || !r) return;
    const controller = new AbortController();
    current = { controller, request: r.id };
    live[r.id] = { startedAt: new Date().toISOString(), step: 0, activity: [] };
    current.done = (async () => {
      try {
        await update(r.id, { status: 'writing', error: '' });
        await team({ before: await load(dir), task: requestTask(r), steps: REQUEST_STEPS, most: 1, request: r, signal: controller.signal, report: changes => { Object.assign(live[r.id], changes); changed(); } });
        requests = requests.filter(x => x.id !== r.id); // the proposal has taken its place
        await save();
      } catch (e) {
        await update(r.id, closing ? { status: 'waiting' } : { status: 'failed', error: controller.signal.aborted ? 'You stopped this.' : e.message.trim().slice(0, 600) });
      }
      await clean().catch(() => {});
    })().finally(() => { delete live[r.id]; current = null; changed(); next(); });
  }
  const mine = id => requests.find(r => r.id === id) ?? fail(404, 'That request is no longer there.');

  return {
    onChange(listener) { changed = listener; },
    async start(theme = '') {
      if (current) fail(409, current.request ? 'They are writing up a request. Try again when it’s done.' : 'They are already working on ideas.');
      if (typeof theme !== 'string' || theme.length > 2000) fail(400, 'Keep the theme under 2,000 characters.');
      const controller = new AbortController();
      current = { controller }; // held from here on, so a request can't slip in
      try {
        if ((await load(dir)).filter(p => p.status === 'ready').length >= 3) fail(400, 'Three proposals are already waiting for you. Decide on those first.');
      } catch (e) { current = null; next(); throw e; }
      state = {};
      set({ status: 'running', step: 0, activity: [], startedAt: new Date().toISOString() });
      current.done = work(theme.trim(), controller.signal)
        .then(ids => set({ status: 'done', ids }), e => set({ status: controller.signal.aborted ? 'idle' : 'failed', error: e.message }))
        .then(clean)
        .catch(e => set({ status: 'failed', error: e.message }))
        .finally(() => { set({ activity: [], finishedAt: new Date().toISOString() }); current = null; next(); });
    },
    async request({ kind, title, note: text = '' } = {}) {
      if (!['bug', 'feature'].includes(kind)) fail(400, 'Choose bug or feature.');
      if (typeof title !== 'string' || !title.trim()) fail(400, 'Give it a short title.');
      if (title.length > 120) fail(400, 'Keep the title under 120 characters. Put the rest in the description.');
      if (typeof text !== 'string' || text.length > 5000) fail(400, 'Keep the description under 5,000 characters.');
      const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      requests = [...requests, { id, kind, title: title.trim(), text: text.trim(), at: new Date().toISOString(), status: 'waiting' }];
      await save();
      next();
      changed();
    },
    async retry(id) {
      if (mine(id).status !== 'failed') fail(400, 'This is already in line.');
      await update(id, { status: 'waiting', error: '' });
      next();
    },
    async remove(id) {
      if (mine(id).status === 'writing') fail(400, 'Stop it first.');
      requests = requests.filter(r => r.id !== id);
      changed();
      await save();
    },
    async stop() { const job = current; job?.controller.abort(); await job?.done; },
    async stopRequest(id) { if (current?.request === id) await this.stop(); },
    resume: next, // carry on with what was in line when the page was last closed
    async close() { closing = true; await this.stop(); await writing; },
    view: () => ({ ...state, steps: STEPS, requests: requests.map(r => ({ ...r, ...live[r.id], steps: REQUEST_STEPS })) }),
    idle: async () => { while (current) await current.done; },
  };
}
