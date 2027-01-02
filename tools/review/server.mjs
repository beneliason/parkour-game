// npm run review             open the review page
// npm run review -- --list   print each proposal's status and Ben's latest note
// npm run review -- --check  check the proposal files
// npm run review -- --sign-off 001-short-name   dev lead only: confirm the assessment matches the current pitch
import { watch } from 'node:fs';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createBuilder } from './builder.mjs';
import { createIdeas } from './ideas.mjs';
import { createOutside } from './outside.mjs';
import { createReleaser } from './release.mjs';
import { DEFAULT_DIR, decide, load, signOff } from './proposals.mjs';

const PAGE = new URL('./index.html', import.meta.url);
const RUNNER = new URL('./runner.png', import.meta.url);

// Without a builder, approving only records the decision
export function start({ port = 0, dir = DEFAULT_DIR, builder = null, releaser = null, ideas = null, outside = null } = {}) {
  const list = async () => ({
    items: (await load(dir)).map(p => ({ ...p, build: builder?.view(p.id) ?? null })),
    release: releaser?.view() ?? null,
    ideas: ideas?.view() ?? null,
    outside: outside?.view() ?? [],
  });

  // Every open page holds a connection, and each change is pushed down it straight away
  const pages = new Set();
  let pending = null;
  const push = () => {
    pending ??= setTimeout(async () => {
      pending = null;
      try {
        const data = `data: ${JSON.stringify(await list())}\n\n`;
        for (const page of pages) page.write(data);
      } catch { /* a file was mid-write; its next change triggers another push */ }
    }, 50);
  };
  for (const part of [releaser, ideas]) part?.onChange?.(push);
  outside?.onChange?.(() => { push(); releaser?.refresh().catch(() => {}); });
  // Edits elsewhere give no signal, so look for them while a page is open
  const looking = setInterval(() => { if (pages.size) outside?.refresh().catch(() => {}); }, 4000);
  looking.unref();
  let inGame = '';
  builder?.onChange?.(() => {
    push();
    // A feature just joined the game, so the release list has changed
    const now = JSON.stringify(builder.added?.() ?? []);
    if (now !== inGame) { inGame = now; releaser?.refresh().catch(() => {}); }
  });
  const watcher = watch(dir, { persistent: false }, push);
  watcher.on('error', () => {});
  const server = http.createServer(async (req, res) => {
    const send = (code, body) => res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
    try {
      // Only this page may talk to the server, so other websites cannot approve work
      const host = `127.0.0.1:${server.address().port}`;
      if (req.headers.host !== host) return send(403, { error: `Open http://${host} instead.` });
      if (req.method === 'GET' && req.url === '/') {
        const page = await readFile(PAGE);
        return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY' }).end(page);
      }
      if (req.method === 'GET' && req.url === '/runner.png') {
        return res.writeHead(200, { 'content-type': 'image/png' }).end(await readFile(RUNNER));
      }
      if (req.method === 'GET' && req.url === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
        res.write(`data: ${JSON.stringify(await list())}\n\n`);
        pages.add(res);
        outside?.refresh().catch(() => {});
        releaser?.refresh().catch(() => {}); // pick up commits made outside this page
        res.on('close', () => pages.delete(res));
        return;
      }
      if (req.method === 'GET' && req.url === '/api/proposals') return send(200, await list());
      if (req.method === 'POST' && ['/api/decisions', '/api/builds', '/api/release', '/api/ideas', '/api/outside'].includes(req.url)) {
        if (req.headers.origin !== `http://${host}` || req.headers['content-type'] !== 'application/json') return send(403, { error: 'Not allowed.' });
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 20000) return send(413, { error: 'That note is too long.' });
        }
        let input;
        try { input = JSON.parse(body); } catch { return send(400, { error: 'Invalid request.' }); }
        input ??= {};
        if (req.url === '/api/release') {
          if (!releaser) return send(400, { error: 'Releasing is turned off.' });
          if (input.action === 'fix') {
            const r = releaser.view();
            if (!outside || r.status !== 'failed' || !r.canFix) return send(400, { error: 'There is nothing here for Claude to fix.' });
            await outside.fixGame(r.error, () => releaser.check([]).catch(() => {}));
          } else await (input.action === 'check' ? releaser.check(input.leaveOut) : releaser.release());
        } else if (req.url === '/api/outside') {
          if (!outside) return send(400, { error: 'This is turned off.' });
          await (input.action === 'check-all' ? outside.checkAll() : input.action === 'fix' ? outside.fix(input.id, input.note) : input.action === 'stop' ? outside.stop(input.id) : input.action === 'check' ? outside.check(input.id, input.note) : outside.add(input.id, input.note));
        } else if (req.url === '/api/ideas') {
          if (!ideas) return send(400, { error: 'New ideas are turned off.' });
          const act = { stop: () => ideas.stop(), start: () => ideas.start(input.note), request: () => ideas.request(input), retry: () => ideas.retry(input.id), remove: () => ideas.remove(input.id), 'stop-request': () => ideas.stopRequest(input.id) };
          if (!Object.hasOwn(act, input.action)) return send(400, { error: 'Invalid request.' });
          await act[input.action]();
        } else if (req.url === '/api/builds') {
          if (!builder) return send(400, { error: 'Building is turned off.' });
          await builder.act(input.id, input.action, input.note);
        } else {
          await decide(input, dir);
          if (builder && input.decision !== 'approved') await builder.act(input.id, 'stop');
          if (builder && input.decision === 'approved') {
            await builder.act(input.id, 'start', ['ready', 'failed', 'stopped'].includes(builder.view(input.id)?.status) ? `The proposal was approved again. Bring the work in line with it. ${input.note ?? ''}` : input.note);
          }
        }
        return send(200, await list());
      }
      send(404, { error: 'Not found.' });
    } catch (e) {
      send(Number.isInteger(e.code) ? e.code : 500, { error: e.message });
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', e => { watcher.close(); reject(e); });
    server.once('close', () => { clearTimeout(pending); clearInterval(looking); watcher.close(); });
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const flag = process.argv[2];
  if (flag === '--sign-off') {
    try {
      await signOff(process.argv[3]);
      console.log(`${process.argv[3]} signed off`);
    } catch (e) {
      console.error(e.message);
      process.exitCode = 1;
    }
  } else if (flag === '--list' || flag === '--check') {
    const items = await load();
    for (const p of items) {
      if (flag === '--list') {
        console.log(`${p.id}  ${p.status}${p.changedSinceDecision ? ' (changed since last decision)' : ''}`);
        const last = p.history.at(-1);
        if (last) console.log(`  last decision: ${last.decision}${last.note ? ` - ${last.note}` : ''}`);
      }
      for (const e of p.errors) console.log(`  ${p.id}: ${e}`);
    }
    if (flag === '--check') {
      const bad = items.filter(p => p.errors.length).length;
      console.log(bad ? `${bad} proposal(s) need fixing` : `${items.length} proposal(s) OK`);
      process.exitCode = bad ? 1 : 0;
    }
  } else {
    const port = Number(process.env.PORT) || 4173;
    try {
      const root = fileURLToPath(new URL('../../', import.meta.url));
      const builder = await createBuilder({ root, dir: DEFAULT_DIR });
      const outside = await createOutside({ root });
      const ideas = createIdeas({ root, dir: DEFAULT_DIR });
      const site = await readFile(new URL('./site.json', import.meta.url), 'utf8').then(JSON.parse, () => null);
      const releaser = await createReleaser({
        root,
        site,
        describe: async () => Object.fromEntries((await load()).filter(p => p.proposal).map(p => [p.id, p.proposal])),
        record: async () => {
          const decided = (await load()).filter(p => p.history.length).map(p => `proposals/${p.id}.json`);
          return decided.length ? [...decided, 'proposals/decisions.json'] : [];
        },
        released: ids => builder.markReleased(ids),
      });
      for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { outside.close(); await ideas.close(); await builder.close(); process.exit(0); });
      await start({ port, builder, releaser, ideas, outside }).catch(async e => { await builder.close(); throw e; });
      ideas.resume();
      console.log(`Review proposals at http://127.0.0.1:${port}  (Ctrl+C to stop, which also stops any build)`);
    } catch (e) {
      console.error(e.code === 'EADDRINUSE' ? `Port ${port} is in use. Try: PORT=4174 npm run review` : e.message);
      process.exitCode = 1;
    }
  }
}
