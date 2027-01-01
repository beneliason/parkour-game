// A bot searches for a route through each level, then replays it in the real game loop.
// It proves a level is possible, not that it is fair or fun.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launch } from './harness.mjs';

let game;
before(async () => { game = await launch(); });
after(() => game?.close());

function findRoute(level) {
  const HOLD = 6;       // ticks per decision
  const WIDTH = 300;    // routes kept at each depth
  const MAX_DEPTH = 900;
  const MOVES = [[1, 0], [1, 1], [0, 0], [0, 1], [-1, 0], [-1, 1]];

  const realDeath = startDeath;
  const realParticles = spawnParticles;
  let died = false;
  startDeath = () => { died = true; };
  spawnParticles = () => {};

  const numbers = ['x', 'y', 'vx', 'vy', 'jumpsLeft', 'onGround', 'finished', 'runTimer'];
  const save = () => ({
    time: gameTime,
    player: numbers.map(k => player[k]),
    crumbles: platforms.filter(p => p.type === 'crumble').map(p => [p.crumbleState, p.crumbleTimer, p.fallVy, p.y]),
  });
  const restore = s => {
    gameTime = s.time;
    numbers.forEach((k, i) => { player[k] = s.player[i]; });
    let i = 0;
    for (const p of platforms) {
      if (p.type === 'crumble') [p.crumbleState, p.crumbleTimer, p.fallVy, p.y] = s.crumbles[i++];
      if (p.type === 'moving') placeMovingPlatform(p);
    }
  };

  try {
    gameTime = 0;
    loadLevel(level);
    player.invincible = 0;
    let beam = [{ state: save(), move: null, parent: null }];
    for (let depth = 0; depth < MAX_DEPTH && beam.length; depth++) {
      const next = new Map();
      for (const node of beam) {
        for (const move of MOVES) {
          restore(node.state);
          if (move[1] && player.jumpsLeft === 0) continue;
          died = false;
          keys.ArrowRight = move[0] > 0;
          keys.ArrowLeft = move[0] < 0;
          if (move[1]) player.jump();
          for (let t = 0; t < HOLD && !died && !player.finished; t++) {
            gameTime += 1 / 60;
            updatePlatforms();
            player.update();
          }
          // The finish must be reached from above, not by falling past it
          const finish = platforms.find(p => p.isFinish);
          if (player.finished && player.y + player.height > finish.y + 2) continue;
          if (died || player.y > 480) continue;
          const child = { move, parent: node, x: player.x, jumps: player.jumpsLeft, y: player.y };
          if (player.finished) {
            const moves = [];
            for (let n = child; n.parent; n = n.parent) moves.push(n.move);
            return { moves: moves.reverse(), hold: HOLD };
          }
          const key = [Math.round(player.x / 12), Math.round(player.y / 16), Math.round(player.vy / 3), player.jumpsLeft].join();
          if (!next.has(key)) { child.state = save(); next.set(key, child); }
        }
      }
      // Prefer progress, but value spare jumps and height
      const score = n => n.x + n.jumps * 60 - n.y * 0.3;
      beam = [...next.values()].sort((a, b) => score(b) - score(a)).slice(0, WIDTH);
    }
    return null;
  } finally {
    startDeath = realDeath;
    spawnParticles = realParticles;
    keys.ArrowRight = keys.ArrowLeft = false;
  }
}

for (let level = 0; level < 4; level++) {
  test(`level ${level + 1} can be finished without dying`, async () => {
    const page = await game.open();
    assert.equal(await page.evaluate(() => LEVELS.length), 4, 'update this test when adding levels');
    const route = await page.evaluate(findRoute, level);
    assert.ok(route, 'no route found');
    const end = await page.evaluate((index, { moves, hold }) => {
      gameTime = 0;
      loadLevel(index);
      gameState.lives = 3;
      for (const [direction, jump] of moves) {
        keys.ArrowRight = direction > 0;
        keys.ArrowLeft = direction < 0;
        if (jump) player.jump();
        for (let t = 0; t < hold && gameState.phase === 'playing'; t++) step();
      }
      return { phase: gameState.phase, lives: gameState.lives };
    }, level, route);
    assert.deepEqual(end, { phase: 'levelComplete', lives: 3 });
  });
}

test('screenshots for review', async () => {
  const dir = fileURLToPath(new URL('./screenshots/', import.meta.url));
  await mkdir(dir, { recursive: true });
  const views = {
    desktop: { width: 1280, height: 720 },
    'phone-landscape': { width: 844, height: 390, hasTouch: true, isMobile: true },
    'phone-portrait': { width: 390, height: 844, hasTouch: true, isMobile: true },
  };
  for (const [name, viewport] of Object.entries(views)) {
    const page = await game.open({ viewport });
    await page.evaluate(() => runFrames(0.5));
    await page.screenshot({ path: `${dir}${name}.png` });
    assert.deepEqual(page.errors, []);
  }
});
