import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './harness.mjs';

let game;
before(async () => { game = await launch(); });
after(() => game?.close());

for (const hz of [30, 60, 120, 144]) {
  test(`one second of running covers 330px at ${hz}Hz`, async () => {
    const page = await game.open();
    const distance = await page.evaluate(rate => {
      platforms = [{ type: 'normal', x: -100, y: 460, width: 99999, height: 20 }];
      spikes = []; checkpoints = []; FINISH_X = 1e9;
      player.y = 424;
      const start = player.x;
      keys.ArrowRight = true;
      runFrames(1, rate);
      return player.x - start;
    }, hz);
    assert.ok(Math.abs(distance - 330) <= 11, `moved ${distance}px`);
  });
}

test('moving platforms follow simulated time at every refresh rate', async () => {
  const at = async hz => (await game.open()).evaluate(rate => { runFrames(2, rate); return gameTime; }, hz);
  const [slow, fast] = [await at(60), await at(120)];
  assert.ok(Math.abs(slow - fast) <= 2 / 60, `${slow}s vs ${fast}s`);
});

test('the player always lands on vertically moving platforms', async () => {
  const page = await game.open();
  const result = await page.evaluate(() => {
    let drops = 0;
    const misses = [];
    for (let level = 0; level < LEVELS.length; level++) {
      LEVELS[level].platforms.forEach((def, index) => {
        if (def.axis !== 'y') return;
        for (let i = 0; i < 300; i++) {
          loadLevel(level);
          gameTime = i * 0.037; // loading a level sets it to 0
          for (const q of platforms) if (q.type === 'moving') placeMovingPlatform(q);
          spikes = [];
          const p = platforms[index];
          platforms = [p];
          player.x = p.x + 20;
          player.y = p.y - player.height - 60 - (i % 17) * 5.3;
          drops++;
          for (let tick = 0; tick < 120 && !player.onGround; tick++) { updatePlatforms(); gameTime += 1 / 60; player.update(); }
          if (!player.onGround) misses.push(`L${level + 1} x=${def.x}`);
        }
      });
    }
    return { drops, misses };
  });
  assert.ok(result.drops > 1000);
  assert.deepEqual(result.misses, []);
});

test('the player stays on a moving platform through a stutter', async () => {
  const page = await game.open();
  const lost = await page.evaluate(() => {
    let count = 0;
    for (let i = 0; i < 100; i++) {
      loadLevel(3);
      gameTime = i * 0.041; // loading a level sets it to 0
      for (const q of platforms) if (q.type === 'moving') placeMovingPlatform(q);
      spikes = [];
      const p = platforms.find(q => q.type === 'moving' && q.axis === 'y' && q.range === 95);
      platforms = [p];
      player.x = p.x + 20;
      player.y = p.y - player.height - 5;
      runFrames(0.5);
      runFrames(0.2, 5); // one 200ms frame
      runFrames(0.5);
      if (!player.onGround) count++;
    }
    return count;
  });
  assert.equal(lost, 0);
});

// Jumps on the spot and records every step from just before the landing until the view settles.
const landing = async () => (await game.open()).evaluate(() => {
  runFrames(1.5);
  let feet;
  const drawImage = ctx.drawImage.bind(ctx);
  ctx.drawImage = (...a) => { if (a[0] === avatar) feet = a[6] + a[8]; return drawImage(...a); };
  player.jump();
  const steps = [];
  for (let i = 0; i < 110; i++) {
    runFrames(1 / 60);
    steps.push({ onGround: player.onGround, feet, ground: player.y + player.height - camera.y, cameraY: camera.y });
  }
  const landed = steps.findIndex(s => s.onGround);
  return { landed, steps: steps.slice(landed - 3) };
});

test('the feet stay level with the platform after landing', async () => {
  const { landed, steps } = await landing();
  assert.ok(landed > 10, 'the player jumped and landed');
  const gaps = steps.filter(s => s.onGround).map(s => Math.abs(s.feet - s.ground));
  assert.ok(Math.max(...gaps) < 0.01, `feet drift up to ${Math.max(...gaps)}px from the platform`);
});

test('the camera does not jolt when the player lands', async () => {
  const { landed, steps } = await landing();
  assert.ok(landed > 10, 'the player jumped and landed');
  const speeds = steps.slice(1).map((s, i) => s.cameraY - steps[i].cameraY);
  const jolts = speeds.slice(1).map((v, i) => Math.abs(v - speeds[i]));
  assert.ok(Math.max(...jolts) < 3, `camera speed changes by ${Math.max(...jolts)}px in one step`);
});

test('riding a moving platform keeps the feet exactly on it, and the player in the same spot', async () => {
  const page = await game.open();
  const result = await page.evaluate(() => {
    let rides = 0, total = 0, lostGround = 0, feetOff = 0, drift = 0;
    for (let level = 0; level < LEVELS.length; level++) {
      const count = LEVELS[level].platforms.filter(q => q.type === 'moving').length;
      total += count;
      for (let n = 0; n < count; n++) {
        loadLevel(level);
        spikes = []; checkpoints = [];
        const p = platforms.filter(q => q.type === 'moving')[n];
        platforms = [p];
        player.x = p.x + 20;
        player.y = p.y - player.height - 2;
        for (let tick = 0; tick < 60 && !player.onGround; tick++) runFrames(1 / 60);
        if (!player.onGround) continue;
        rides++;
        const spot = player.x - p.x;
        for (let tick = 0; tick < 300; tick++) {
          runFrames(1 / 60);
          if (!player.onGround) lostGround++;
          feetOff = Math.max(feetOff, Math.abs(player.y + player.height - p.y));
          drift   = Math.max(drift, Math.abs(player.x - p.x - spot));
        }
      }
    }
    return { rides, total, lostGround, feetOff, drift };
  });
  assert.ok(result.total > 0);
  assert.equal(result.rides, result.total, 'landed on every moving platform');
  assert.equal(result.lostGround, 0);
  assert.ok(result.feetOff < 0.01, `feet were ${result.feetOff}px off the platform`);
  assert.ok(result.drift < 0.01, `the player slid ${result.drift}px along the platform`);
});
