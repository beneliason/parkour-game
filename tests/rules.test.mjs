import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './harness.mjs';

let game;
before(async () => { game = await launch(); });
after(() => game?.close());

const press = code => document.dispatchEvent(new KeyboardEvent('keydown', { code }));

test('dying costs a life and returns the player to the checkpoint', async () => {
  const page = await game.open();
  const s = await page.evaluate(() => {
    gameState.checkpoint = 0;
    handleDeath();
    return { lives: gameState.lives, x: player.x, cp: checkpoints[0].x };
  });
  assert.equal(s.lives, 2);
  assert.equal(s.x, s.cp + 10);
});

test('losing every life restarts the level with full lives', async () => {
  const page = await game.open();
  const s = await page.evaluate(() => {
    loadLevel(1);
    gameState.checkpoint = 0;
    for (let i = 0; i < 3; i++) handleDeath();
    return { lives: gameState.lives, level: gameState.level, checkpoint: gameState.checkpoint };
  });
  assert.deepEqual(s, { lives: 3, level: 1, checkpoint: -1 });
});

test('finishing a level loads the next one', async () => {
  const page = await game.open();
  const level = await page.evaluate(() => {
    player.x = FINISH_X + 80;
    player.y = 200;
    runFrames(3);
    return gameState.level;
  });
  assert.equal(level, 1);
});

test('all crumbled platforms come back after a respawn', async () => {
  const page = await game.open();
  const missing = await page.evaluate(() => {
    loadLevel(2);
    gameState.checkpoint = 1;
    const crumbles = platforms.filter(p => p.type === 'crumble');
    for (const p of crumbles) { p.crumbleState = 'falling'; p.y = 2000; }
    handleDeath();
    return crumbles.filter(p => p.crumbleState !== 'solid').length;
  });
  assert.equal(missing, 0);
});

test('falling past a checkpoint does not claim it', async () => {
  const page = await game.open();
  const checkpoint = await page.evaluate(() => {
    player.x = checkpoints[0].x - 40; player.y = 500; player.vy = 5;
    keys.ArrowRight = true;
    runFrames(0.1);
    return gameState.checkpoint;
  });
  assert.equal(checkpoint, -1);
});

test('falling past the finish does not win the level', async () => {
  const page = await game.open();
  const phase = await page.evaluate(() => {
    player.x = FINISH_X + 46; player.y = 420; player.vy = 5;
    keys.ArrowRight = true;
    runFrames(0.1);
    return gameState.phase;
  });
  assert.equal(phase, 'playing');
});

test('R on the win screen restarts from Level 1', async () => {
  const page = await game.open();
  await page.evaluate(() => { loadLevel(3); gameState.phase = 'allDone'; });
  await page.evaluate(press, 'KeyR');
  assert.equal(await page.evaluate(() => gameState.level), 0);
});

test('Space does not press a music button that was just clicked', async () => {
  const page = await game.open();
  await page.click('#nextTrackBtn');
  const track = await page.evaluate(() => music.trackName());
  await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => music.trackName()), track);
  await page.click('#muteBtn');
  await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => music.isMuted()), true);
});

test('held keys are released when the window loses focus', async () => {
  const page = await game.open();
  await page.evaluate(press, 'ArrowRight');
  const held = await page.evaluate(() => { window.dispatchEvent(new Event('blur')); return Boolean(keys.ArrowRight); });
  assert.equal(held, false);
});

test('the game keeps running if the avatar image fails to load', async () => {
  const page = await game.open({ blockAvatar: true });
  await page.evaluate(() => runFrames(0.5)).catch(() => {});
  assert.ok(await page.evaluate(() => gameTime) > 0.4);
});

test('sound starts after the first tap on a phone', async () => {
  const page = await game.open({ viewport: { width: 844, height: 390, isMobile: true, hasTouch: true } });
  await page.tap('#btnJump');
  await page.waitForFunction(() => music.state() === 'running', { polling: 50, timeout: 5000 });
});

test('the whole game fits in a small desktop window', async () => {
  const page = await game.open({ viewport: { width: 800, height: 500 } });
  const box = await page.$eval('#gameCanvas', c => { const r = c.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; });
  assert.ok(box[0] >= 0 && box[1] >= 0 && box[2] <= 800 && box[3] <= 500, box.join());
});

test('clicking a locked level or pressing Tab keeps the selection in the menu', async () => {
  const page = await game.open();
  await page.evaluate(() => { progress.unlock(1); openMenu(levelBtns[1]); });
  const inside = () => page.evaluate(() => new Promise(r => setTimeout(() => r(levelMenu.contains(document.activeElement)), 20)));
  await page.click('.level-btn:nth-child(4)');
  assert.ok(await inside());
  for (let i = 0; i < 6; i++) { await page.keyboard.press('Tab'); assert.ok(await inside()); }
  assert.equal(await page.evaluate(() => menuOpen), true);
});

test('spikes are drawn on top of platforms, so nothing hides them', async () => {
  const page = await game.open();
  const shown = await page.evaluate(() => {
    const row = { x: 300, y: 300, width: 56, height: 20 };
    const pixels = covered => {
      spikes = [row]; checkpoints = []; particles.length = 0;
      platforms = covered ? ['normal', 'moving', 'crumble', 'bouncy'].map(type => (
        { type, x: 280, y: 295, ox: 280, oy: 295, width: 100, height: 20, axis: 'x', range: 0, crumbleState: 'solid' })) : [];
      camera.x = camera.y = 0;
      player.x = -500;
      render();
      const { data } = ctx.getImageData(300, 314, 56, 5); // the solid base
      return Array.from(data).join();
    };
    return pixels(false) === pixels(true);
  });
  assert.ok(shown, 'a platform covers part of a spike row');
});
