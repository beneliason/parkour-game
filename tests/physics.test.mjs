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
          gameTime = i * 0.037;
          loadLevel(level);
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
      gameTime = i * 0.041;
      loadLevel(3);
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
