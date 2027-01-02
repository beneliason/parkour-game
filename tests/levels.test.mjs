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

// Options: start at `from` (x, and y of the ground) with the crumbling platforms at the x
// positions in `fallen` gone, use at most `jumps` per landing, or stop on landing past `goalX`.
// `invincible` starts with that many steps of safety from spikes, as after a respawn.
// To show there is no route, `exhaustive` drops no route for being slow or low: it tries each
// situation once, until none are left. It does not go back to the left of `from`.
function findRoute(level, { from, fallen = [], jumps = MAX_JUMPS, goalX = Infinity, invincible = 0, exhaustive = false } = {}) {
  const HOLD = 6;       // ticks per decision
  const WIDTH = exhaustive ? Infinity : 300; // routes kept at each depth
  const LOWEST = exhaustive ? canvas.height + 150 : 480;
  const seen = new Set();
  const MAX_DEPTH = 900;
  const MOVES = [[1, 0], [1, 1], [0, 0], [0, 1], [-1, 0], [-1, 1]];

  const realDeath = startDeath;
  const realParticles = spawnParticles;
  let died = false;
  startDeath = () => { died = true; };
  spawnParticles = () => {};

  const numbers = ['x', 'y', 'vx', 'vy', 'jumpsLeft', 'onGround', 'finished', 'runTimer', 'invincible'];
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
    player.invincible = invincible;
    player.jumpsLeft = jumps;
    if (from) { player.x = from.x; player.y = from.y - player.height; }
    for (const p of platforms) if (fallen.includes(p.x)) { p.crumbleState = 'falling'; p.y = 2000; }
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
            player.jumpsLeft = Math.min(player.jumpsLeft, jumps);
          }
          // The finish must be reached from above, not by falling past it
          const finish = platforms.find(p => p.isFinish);
          if (player.finished && player.y + player.height > finish.y + 2) continue;
          if (died || player.y > LOWEST) continue;
          const child = { move, parent: node, x: player.x, jumps: player.jumpsLeft, y: player.y };
          if (player.finished || (player.onGround && player.x > goalX)) {
            const moves = [];
            for (let n = child; n.parent; n = n.parent) moves.push(n.move);
            return { moves: moves.reverse(), hold: HOLD };
          }
          let key = [Math.round(player.x / 12), Math.round(player.y / 16), Math.round(player.vy / 3), player.jumpsLeft].join();
          if (exhaustive) {
            // Crumbling ledges and safety only run out, so coming back later never helps
            key += platforms.filter(p => p.type === 'crumble').map(p => p.crumbleState[0] + Math.ceil(p.crumbleTimer / HOLD));
            if (player.x < from.x - 50 || seen.has(key)) continue;
            seen.add(key);
          }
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

test('two jumps per landing get past the high ledge in Level 1', async () => {
  const page = await game.open();
  const route = await page.evaluate(findRoute, 0, { jumps: 2, goalX: 850 });
  assert.ok(route, 'no route found');
});

for (const [name, options] of Object.entries({
  moving: { from: { x: 1000, y: 350 } },
  crumbling: { from: { x: 1750, y: 340 }, fallen: [1700] },
  bouncy: { from: { x: 2700, y: 500 } },
})) {
  test(`Level 1 can be finished from the ground below the first ${name} platform`, async () => {
    const page = await game.open();
    const found = await page.evaluate(({ from, fallen = [] }) => ({
      ground: platforms.some(p => p.type === 'normal' && p.y === from.y && from.x >= p.x && from.x + player.width <= p.x + p.width),
      fallen: fallen.every(x => platforms.some(p => p.type === 'crumble' && p.x === x)),
    }), options);
    assert.deepEqual(found, { ground: true, fallen: true }, 'update the positions in this test');
    assert.ok(await page.evaluate(findRoute, 0, options), 'no route found');
  });
}

// Level 3's climb, from its first checkpoint to the first step beyond the spike wall
const climb = { from: { x: 1750, y: 290 }, goalX: 2330, exhaustive: true };
for (const [name, options, passes] of [
  ['can be passed with three jumps', {}, true],
  ['cannot be passed with one jump per landing', { jumps: 1 }, false],
  ['cannot be passed using only the first ledge', { fallen: [2130, 2050] }, false],
  ['cannot be passed with one jump per landing just after a respawn', { jumps: 1, invincible: 90 }, false],
  ['cannot be passed using only the first ledge just after a respawn', { fallen: [2130, 2050], invincible: 90 }, false],
]) {
  test(`the climb in Level 3 ${name}`, async () => {
    const page = await game.open();
    const ledges = await page.evaluate(() => LEVELS[2].platforms.filter(p => p.type === 'crumble' && p.x > 1980 && p.x < 2285).map(p => p.x));
    assert.deepEqual(ledges, [2000, 2130, 2050], 'update the positions in this test');
    const route = await page.evaluate(findRoute, 2, { ...climb, ...options });
    assert.equal(Boolean(route), passes);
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
