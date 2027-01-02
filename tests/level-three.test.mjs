// Level 3's crumbling climb: three ledges up, over a spike wall, two steps down.
// Routes through it are checked by the bot in levels.test.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './harness.mjs';

let game;
before(async () => { game = await launch(); });
after(() => game?.close());

async function openClimb() {
  const page = await game.open();
  await page.evaluate(() => {
    // From the checkpoint ledge to the platform after the steps, in order
    window.climb = () => platforms.filter(p => p.x >= 1740 && p.x <= 2850);
    window.standOn = (p, x = p.x + p.width / 2 - player.width / 2) => {
      player.x = x;
      player.y = p.y - player.height;
      player.vx = player.vy = 0;
    };
    // Jump `count` times, each at the very top of the one before
    window.perfectJumps = count => {
      for (let i = 0; i < count; i++) {
        player.jump();
        do player.update(); while (player.vy + GRAVITY < 0);
      }
    };
    loadLevel(2);
  });
  return page;
}

test('Level 3 is as long as before and has the whole climb', async () => {
  const page = await openClimb();
  const s = await page.evaluate(() => ({ finish: FINISH_X, types: climb().map(p => p.type) }));
  assert.deepEqual(s, { finish: 5800, types: ['normal', 'crumble', 'crumble', 'crumble', 'normal', 'normal', 'normal'] });
});

test('each ledge is too high for one perfect jump, but not for two', async () => {
  const page = await openClimb();
  const { rises, one, two } = await page.evaluate(() => {
    const ys = climb().slice(0, 4).map(p => p.y);
    const height = count => {
      loadLevel(2);
      platforms = platforms.filter(p => p.isFinish); // nothing to land on
      const from = player.y;
      perfectJumps(count);
      return from - player.y;
    };
    return { rises: ys.slice(1).map((y, i) => ys[i] - y), one: height(1), two: height(2) };
  });
  assert.ok(one > 140, `one jump rises ${one}`);
  // Landing forgives 2 units
  for (const rise of rises) assert.ok(rise > one + 2 && rise < two, `${rise} is not between ${one} and ${two}`);
});

test('the spike wall is too high for three perfect jumps from the first ledge, and has no gaps', async () => {
  const page = await openClimb();
  const s = await page.evaluate(() => {
    const wall = spikes.filter(s => s.x === 2285).sort((a, b) => a.y - b.y);
    const last = wall[wall.length - 1];
    const ledge = climb()[1];
    platforms = platforms.filter(p => p === ledge || p.isFinish);
    standOn(ledge);
    step();
    const standing = player.onGround;
    perfectJumps(3);
    return {
      standing,
      feet: player.y + player.height,
      top: wall[0].y,
      gaps: wall.filter((s, i) => i > 0 && s.y > wall[i - 1].y + wall[i - 1].height).length,
      bottom: last.y + last.height,
      deadly: canvas.height + 150, // falling this far costs a life
    };
  });
  assert.ok(s.standing && s.feet > s.top && s.gaps === 0 && s.bottom > s.deadly, JSON.stringify(s));
});

test('running right after a respawn ends at the spike wall', async () => {
  const page = await openClimb();
  const s = await page.evaluate(() => {
    // Solid ground all the way, so only the wall can stop the player
    platforms = [{ type: 'normal', x: 1740, y: 290, width: 1200, height: 20 }, platforms.find(p => p.isFinish)];
    gameState.checkpoint = 0;
    respawnAtCheckpoint();
    keys.ArrowRight = true;
    for (let t = 0; t < 200 && gameState.phase === 'playing'; t++) step();
    keys.ArrowRight = false;
    return { phase: gameState.phase, beforeWall: player.x < 2285 };
  });
  assert.deepEqual(s, { phase: 'dying', beforeWall: true });
});

test('from each ledge and step, the next one is on screen when standing still', async () => {
  const page = await openClimb();
  const s = await page.evaluate(() => {
    const hidden = [];
    let checked = 0;
    for (let i = 0; i < climb().length - 1; i++) {
      for (const side of ['left', 'right']) {
        loadLevel(2);
        const [p, next] = climb().slice(i);
        p.type = 'normal'; // keep a ledge up while the camera settles
        standOn(p, side === 'left' ? p.x : p.x + p.width - player.width);
        for (let t = 0; t < 180; t++) step();
        const standing = player.onGround && player.y + player.height === p.y;
        const x = next.x - camera.x;
        const y = next.y - camera.y;
        const visible = x >= 0 && x + next.width <= canvas.width && y >= 0 && y + next.height <= canvas.height;
        if (!standing || !visible) hidden.push({ i, side, standing, x, y });
        checked++;
      }
    }
    return { hidden, checked };
  });
  assert.deepEqual(s, { hidden: [], checked: 12 });
});

for (const count of [1, 2, 3]) {
  test(`falling after climbing ${count} of the ledges costs one life and brings every ledge back`, async () => {
    const page = await openClimb();
    const s = await page.evaluate(count => {
      const ledges = climb().slice(1, 4);
      const tops = ledges.map(p => p.y);
      for (const p of ledges.slice(0, count)) { standOn(p); step(); }
      const shaking = ledges.filter(p => p.crumbleState === 'shaking').length;
      for (let t = 0; t < 600 && gameState.lives === 3; t++) step(); // stand until the last one falls
      return {
        shaking,
        lives: gameState.lives,
        atCheckpoint: player.x === checkpoints[0].x + 10,
        back: ledges.every((p, i) => p.crumbleState === 'solid' && p.y === tops[i]),
      };
    }, count);
    assert.deepEqual(s, { shaking: count, lives: 2, atCheckpoint: true, back: true });
  });
}
