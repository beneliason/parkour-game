// Level 1 lets a new player try each kind of platform before it can cost a life.
// Routes through the whole level are checked by the bot in levels.test.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './harness.mjs';

let game;
before(async () => { game = await launch(); });
after(() => game?.close());

test('Level 1 is no longer than before', async () => {
  const page = await game.open();
  const s = await page.evaluate(() => ({
    finish: LEVELS[0].finishX,
    end: Math.max(...LEVELS[0].platforms.map(p => p.x + p.width)),
  }));
  assert.ok(s.finish <= 3550, `finish at ${s.finish}`);
  assert.ok(s.end <= 3850, `ends at ${s.end}`);
});

for (const type of ['moving', 'crumble', 'bouncy']) {
  test(`running off either side of the first ${type} platform lands on solid ground`, async () => {
    const page = await game.open();
    const bad = await page.evaluate(type => {
      const bad = [];
      for (const side of ['ArrowLeft', 'ArrowRight']) {
        for (let i = 0; i < 60; i++) { // all through a moving platform's sweep
          loadLevel(0);
          gameTime = i * 0.1; // loading a level sets it to 0
          for (const q of platforms) if (q.type === 'moving') placeMovingPlatform(q);
          const p = platforms.find(q => q.type === type);
          const top = p.y;
          platforms = platforms.filter(q => q === p || q.type === 'normal'); // no lucky catch by the next one
          player.x = side === 'ArrowLeft' ? p.x - player.width : p.x + p.width;
          player.y = top - player.height;
          keys[side] = true;
          for (let t = 0; t < 120 && !player.onGround && gameState.phase === 'playing'; t++) step();
          keys[side] = false;
          const feet = player.y + player.height;
          const solid = platforms.some(q => q.type === 'normal' && q.y === feet);
          if (!player.onGround || !solid || feet <= top || gameState.lives !== 3) bad.push([side, i, player.x, feet]);
        }
      }
      return bad;
    }, type);
    assert.deepEqual(bad, []);
  });
}

test('standing on the first crumbling platform until it falls costs no life', async () => {
  const page = await game.open();
  const s = await page.evaluate(() => {
    const p = platforms.find(q => q.type === 'crumble');
    const top = p.y;
    player.x = p.x + 30;
    player.y = top - player.height;
    runFrames(3);
    return { state: p.crumbleState, onGround: player.onGround, lower: player.y + player.height > top, lives: gameState.lives };
  });
  assert.deepEqual(s, { state: 'falling', onGround: true, lower: true, lives: 3 });
});

for (const type of ['moving', 'bouncy']) {
  test(`one jump from the ground below gets back onto the first ${type} platform`, async () => {
    const page = await game.open();
    const s = await page.evaluate(type => {
      const p = platforms.find(q => q.type === type);
      const ground = platforms.find(q => q.type === 'normal' && q.y > p.y && q.x < p.x && q.x + q.width > p.x + p.width);
      player.x = p.x + p.width / 2 - player.width / 2;
      player.y = ground.y - player.height;
      step();
      const below = player.onGround && player.y + player.height === ground.y;
      player.jump();
      let back = false;
      for (let t = 0; t < 60 && !back; t++) {
        step();
        back = player.onGround && player.y + player.height === p.y;
      }
      return { below, back };
    }, type);
    assert.deepEqual(s, { below: true, back: true });
  });
}

test('one jump per landing never gets past the high ledge', async () => {
  const page = await game.open();
  const s = await page.evaluate(() => {
    const past = [];
    let jumps = 0;
    const ledge = LEVELS[0].platforms.find(p => p.x === 730);
    for (const from of LEVELS[0].platforms.filter(p => p.x + p.width < ledge.x)) {
      // Run off the end at each part of a stride, jumping at every moment before or after it
      for (let stride = 0; stride < MOVE_SPEED; stride += 0.25) {
        for (let wait = 0; wait < 80; wait++) {
          loadLevel(0);
          spikes = [];
          player.x = from.x + from.width - 110 + stride;
          player.y = from.y - player.height;
          keys.ArrowRight = true;
          for (let t = 0; t < 200 && gameState.phase === 'playing'; t++) {
            if (t === wait) { player.jump(); jumps++; }
            step();
            if (t > wait && player.onGround) break;
          }
          if (player.onGround && player.x + player.width > ledge.x && player.y + player.height <= 400) past.push([from.x, stride, wait, player.x]);
        }
      }
    }
    keys.ArrowRight = false;
    return { jumps, past };
  });
  assert.ok(s.jumps > 1000, `only ${s.jumps} jumps tried`);
  assert.deepEqual(s.past, []);
});

test('no spikes sit on a platform, except in the middle of the first wide ground', async () => {
  const page = await game.open();
  const found = await page.evaluate(() => {
    const found = [];
    for (const s of LEVELS[0].spikes) {
      LEVELS[0].platforms.forEach((p, index) => {
        const rx = p.axis === 'x' ? p.range : 0; // everywhere a moving platform goes
        const ry = p.axis === 'y' ? p.range : 0;
        if (s.x < p.x + p.width + rx && s.x + s.width > p.x - rx &&
            s.y < p.y + p.height + ry && s.y + s.height >= p.y - ry) {
          found.push({ index, before: s.x - p.x, after: p.x + p.width - s.x - s.width });
        }
      });
    }
    return found;
  });
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.equal(found[0].index, 1);
  assert.ok(found[0].before >= 150 && found[0].after >= 150, JSON.stringify(found));
});

test('a running jump onto the first wide ground, or over its spikes, lands safely', async () => {
  const page = await game.open();
  const s = await page.evaluate(() => {
    const bad = [];
    const [start, ground] = LEVELS[0].platforms;
    const spike = LEVELS[0].spikes[0];
    const tries = [];
    for (let x = LEVELS[0].startX; x < start.x + start.width; x += 2) tries.push([x, start.y]);
    const openingJumps = tries.length;
    // Any later is too late to clear them
    for (let x = spike.x - 70; x < spike.x - player.width - 6; x += 2) tries.push([x, ground.y]);
    const spikeJumps = tries.length - openingJumps;
    let cleared = 0;
    for (const [x, y] of tries) {
      loadLevel(0);
      player.x = x;
      player.y = y - player.height;
      player.jump();
      keys.ArrowRight = true;
      do step(); while (!player.onGround && gameState.phase === 'playing');
      if (gameState.phase !== 'playing' || player.y + player.height !== ground.y) bad.push([x, y, player.x]);
      else if (y === ground.y && player.x >= spike.x + spike.width) cleared++;
    }
    keys.ArrowRight = false;
    return { bad, openingJumps, spikeJumps, cleared };
  });
  assert.deepEqual(s.bad, []);
  assert.ok(s.openingJumps > 0 && s.spikeJumps > 0, JSON.stringify(s));
  assert.equal(s.cleared, s.spikeJumps, 'every spike jump lands past the spikes');
});

test('each checkpoint returns the player to solid ground, clear of spikes', async () => {
  const page = await game.open();
  const results = await page.evaluate(() => LEVELS[0].checkpoints.map((cp, i) => {
    loadLevel(0);
    gameState.lives = 3;
    gameState.checkpoint = i;
    handleDeath();
    player.invincible = 0; // the grace time would hide a spike
    runFrames(2);
    const solid = platforms.some(p => p.type === 'normal' && p.y === player.y + player.height);
    return { solid, x: player.x - cp.x, onGround: player.onGround, lives: gameState.lives, phase: gameState.phase };
  }));
  assert.equal(results.length, 3);
  for (const r of results) assert.deepEqual(r, { solid: true, x: 10, onGround: true, lives: 2, phase: 'playing' });
});

test('the first checkpoint comes before the first moving platform', async () => {
  const page = await game.open();
  const s = await page.evaluate(() => {
    const p = LEVELS[0].platforms.find(q => q.type === 'moving');
    return { checkpoint: LEVELS[0].checkpoints[0].x, moving: p.x - p.range };
  });
  assert.ok(s.checkpoint < s.moving, JSON.stringify(s));
});
