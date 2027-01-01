// Runs the product manager and dev lead from the review page: pitch, challenge, answer, final word.
// They work in a separate copy. Only finished, signed-off proposals come back.
import { execFile } from 'node:child_process';
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { runClaude } from './builder.mjs';
import { load, signOff } from './proposals.mjs';

const run = promisify(execFile);
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
export const STEPS = ['Product manager writes', 'Dev lead challenges', 'Product manager answers', 'Dev lead’s final word'];

export function createIdeas({ root, dir, agent = runClaude }) {
  const copy = path.join(root, '.builds', 'ideas');
  const theirs = path.join(copy, 'proposals');
  let state = { status: 'idle' };
  let changed = () => {};
  let current = null;
  const set = changes => { state = { ...state, ...changes }; changed(); };
  const git = args => run('git', args, { cwd: root });
  const clean = async () => { await git(['worktree', 'remove', '--force', copy]).catch(() => {}); await rm(copy, { recursive: true, force: true }); await git(['worktree', 'prune']); };

  async function work(theme, signal) {
    const before = await load(dir);
    const revise = before.filter(p => p.status === 'changes_requested').map(p => p.id);
    await clean();
    await git(['worktree', 'add', '--detach', copy, 'HEAD']);
    await rm(theirs, { recursive: true, force: true });
    await cp(dir, theirs, { recursive: true });

    const known = new Set(before.map(p => p.id));
    const targets = async () => (await load(theirs)).filter(p => (revise.length ? revise.includes(p.id) : !known.has(p.id)));
    const overview = before.map(p => `${p.id}: ${p.status}${p.history.at(-1)?.note ? ` - Ben's note: ${p.history.at(-1).note}` : ''}${p.proposal ? '' : ' (broken file)'}`).join('\n') || 'none yet';
    const task = revise.length ? `Revise only these proposals to act on Ben's notes: ${revise.join(', ')}.` : `Write exactly two new proposals.${theme ? ` Ben asked for this theme: ${theme}` : ''}`;

    for (let i = 0; i < STEPS.length; i++) {
      signal.throwIfAborted();
      set({ step: i, activity: [] });
      const role = i % 2 ? 'dev-lead' : 'product-manager';
      const found = await targets();
      const errors = found.flatMap(p => p.errors.map(e => `${p.id}: ${e}`));
      const instruction = [
        task,
        `Assess ${found.map(p => p.id).join(', ')}. Fill in devLead and add a discussion entry.`,
        `Answer the dev lead on ${found.map(p => p.id).join(', ')}. Change only those files.`,
        `Take your final look at ${found.map(p => p.id).join(', ')}. Rewrite devLead to match the current text and add a final discussion entry.`,
      ][i];
      const { cost } = await agent({
        cwd: copy, mode: 'write', signal, progress: text => set({ activity: [...(state.activity ?? []), { text }].slice(-4) }),
        prompt: `Read .claude/agents/${role}.md and follow it. You cannot run commands here: the checks and sign-off it mentions are run for you, and each proposal's status is listed below.\n\n${instruction}\n\nThe review page does not scroll, so be concise: at most five experience steps, two or three sentences per text field, and short list items.\n${errors.length ? `\nFix these format problems:\n${errors.join('\n')}\n` : ''}\nCurrent proposals:\n${overview}\n`,
      });
      set({ cost: (state.cost ?? 0) + cost });
      if (!(await targets()).length) throw new Error('The product manager did not write any proposals.');
    }

    const finished = (await targets()).slice(0, 3);
    for (const { id } of finished) await signOff(id, theirs);
    for (const { id } of finished) {
      const now = (await load(dir)).find(p => p.id === id);
      const then = before.find(p => p.id === id);
      if (now?.version !== then?.version) throw new Error(`${id} was edited while this was running, so it was left alone.`);
      await writeFile(path.join(dir, `${id}.json`), await readFile(path.join(theirs, `${id}.json`)));
    }
    return finished.map(p => p.id);
  }

  return {
    onChange(listener) { changed = listener; },
    async start(theme = '') {
      if (current) fail(409, 'They are already working on ideas.');
      if (typeof theme !== 'string' || theme.length > 2000) fail(400, 'Keep the theme under 2,000 characters.');
      if ((await load(dir)).filter(p => p.status === 'ready').length >= 3) fail(400, 'Three proposals are already waiting for you. Decide on those first.');
      const controller = new AbortController();
      current = { controller };
      state = {};
      set({ status: 'running', step: 0, activity: [], startedAt: new Date().toISOString() });
      current.done = work(theme.trim(), controller.signal)
        .then(ids => set({ status: 'done', ids }), e => set({ status: controller.signal.aborted ? 'idle' : 'failed', error: e.message }))
        .then(clean)
        .catch(e => set({ status: 'failed', error: e.message }))
        .finally(() => { set({ activity: [], finishedAt: new Date().toISOString() }); current = null; });
    },
    async stop() { current?.controller.abort(); await current?.done; },
    view: () => ({ ...state, steps: STEPS }),
    idle: async () => { await current?.done; },
  };
}
