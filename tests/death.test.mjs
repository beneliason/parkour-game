// A short freeze on each death shows where it happened and what it cost.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './harness.mjs';

let game;
before(async () => { game = await launch(); });
after(() => game?.close());

const PHONE = { width: 390, height: 844, hasTouch: true, isMobile: true };

// Installs helpers in the page: ways to die, and a log of the text drawn each frame.
function setup() {
  window.drawn = [];
  const fillText = ctx.fillText.bind(ctx);
  ctx.fillText = (text, ...rest) => { drawn.push({ text, color: ctx.fillStyle }); return fillText(text, ...rest); };
  window.frame = () => { drawn = []; runFrames(1 / 60); };
  window.texts = () => drawn.map(d => d.text);
  window.hearts = () => drawn.filter(d => d.text === '♥' && d.color === '#ef4444').length;
  window.dieOnSpike = () => { player.x = spikes[0].x + 15; player.y = spikes[0].y - 23; player.vx = 0; player.vy = 0; frame(); };
  window.fallRight = () => { player.x = 1000; player.y = 700; player.vy = 5; frame(); };
  window.fallLeft = () => { player.x = -200; player.y = 700; player.vy = 5; frame(); };
  window.snapshot = () => JSON.stringify({
    player: [player.x, player.y, player.vx, player.vy, player.jumpsLeft],
    platforms: platforms.map(p => [p.x, p.y]),
    camera: [camera.x, camera.y],
    gameTime,
  });
}

async function open(options) {
  const page = await game.open(options);
  await page.evaluate(setup);
  return page;
}

for (const how of ['dieOnSpike', 'fallRight']) {
  test(`${how}: the level freezes for 30 steps with a live red burst`, async () => {
    const page = await open();
    const s = await page.evaluate(how => {
      window[how]();
      const phase = gameState.phase;
      const timer = gameState.phaseTimer;
      const red = particles.filter(p => p.color === '#ef4444' && p.life > 0).length;
      const before = snapshot();
      runFrames(29 / 60);
      const during = { phase: gameState.phase, same: snapshot() === before };
      runFrames(1 / 60);
      return { phase, timer, red, during, after: gameState.phase, lives: gameState.lives };
    }, how);
    assert.equal(s.phase, 'dying');
    assert.equal(s.timer, 30);
    assert.ok(s.red > 0, 'no red burst');
    assert.equal(s.during.phase, 'dying');
    assert.ok(s.during.same, 'player, platforms, camera or gameTime changed during the pause');
    assert.equal(s.after, 'playing');
    assert.equal(s.lives, 2);
  });
}

test('the red burst is drawn during the pause', async () => {
  const page = await open();
  const drawn = await page.evaluate(() => {
    let red = 0;
    const fillRect = ctx.fillRect.bind(ctx);
    ctx.fillRect = (...a) => { if (ctx.fillStyle === '#ef4444') red++; return fillRect(...a); };
    dieOnSpike();
    return red;
  });
  assert.ok(drawn >= 14, `only ${drawn} red squares drawn`);
});

test('exactly one life is lost, then the player is back at the checkpoint and can move', async () => {
  const page = await open();
  const s = await page.evaluate(() => {
    gameState.checkpoint = 0;
    checkpoints[0].reached = true;
    dieOnSpike();
    runFrames(1);
    const lives = gameState.lives;
    const x = player.x;
    keys.ArrowRight = true;
    runFrames(0.3);
    return { lives, x, cp: checkpoints[0].x, moved: player.x - x, phase: gameState.phase };
  });
  assert.equal(s.lives, 2);
  assert.equal(s.x, s.cp + 10);
  assert.equal(s.phase, 'playing');
  assert.ok(s.moved > 20, `moved only ${s.moved}px`);
});

test('without a checkpoint the player returns to the level start', async () => {
  const page = await open();
  const s = await page.evaluate(() => {
    fallRight();
    runFrames(1);
    return { lives: gameState.lives, x: player.x, start: LEVELS[0].startX };
  });
  assert.deepEqual(s, { lives: 2, x: s.start, start: s.start });
});

test("'Lives left' shows 2, then 1, matching the hearts, and is absent on the last life", async () => {
  const page = await open();
  const seen = await page.evaluate(() => {
    const seen = [];
    for (let i = 0; i < 3; i++) {
      dieOnSpike();
      seen.push({ lives: texts().filter(t => t.startsWith('Lives left')), hearts: hearts() });
      runFrames(2);
    }
    return seen;
  });
  assert.deepEqual(seen, [
    { lives: ['Lives left: 2'], hearts: 2 },
    { lives: ['Lives left: 1'], hearts: 1 },
    { lives: [], hearts: 0 },
  ]);
});

test("on an upright phone 'Lives left' is readable and fully on screen", async () => {
  const page = await open({ viewport: PHONE });
  const boxes = await page.evaluate(() => {
    const scale = canvas.getBoundingClientRect().width / canvas.width;
    const out = {};
    for (const how of ['dieOnSpike', 'fallRight', 'fallLeft']) {
      loadLevel(0);
      gameState.lives = 3;
      window[how]();
      out[how] = { ...livesLeftLayout(), scale, shown: texts().includes('Lives left: 2') };
    }
    return out;
  });
  for (const [how, b] of Object.entries(boxes)) {
    assert.ok(b.shown, `${how}: text not drawn`);
    assert.ok(b.h * b.scale >= 13, `${how}: only ${b.h * b.scale}px high`);
    assert.ok(b.x >= 0 && b.x + b.w <= 960, `${how}: x ${b.x}..${b.x + b.w}`);
    assert.ok(b.y >= 0 && b.y + b.h <= 540, `${how}: y ${b.y}..${b.y + b.h}`);
  }
});

test('the last life freezes for 90 steps with empty hearts and names the level that loads', async () => {
  const page = await open();
  const s = await page.evaluate(() => {
    loadLevel(2);
    gameState.lives = 1;
    fallRight();
    const timer = gameState.phaseTimer;
    const shown = texts();
    const empty = hearts() === 0;
    runFrames(89 / 60);
    const still = gameState.phase;
    runFrames(1 / 60);
    return { timer, shown, empty, still, level: gameState.level, lives: gameState.lives };
  });
  assert.equal(s.timer, 90);
  assert.ok(s.empty, 'a heart is still full');
  assert.ok(s.shown.includes('Out of lives'));
  assert.ok(s.shown.includes('Starting Level 3'));
  assert.equal(s.still, 'dying');
  assert.equal(s.level, 2);
  assert.equal(s.lives, 3);
});

for (const level of [0, 1, 2, 3]) {
  for (const between of [false, true]) {
    const how = between ? 'with a checkpoint reached in between' : 'in a row';
    test(`three game overs on Level ${level + 1} ${how} each name and restart that level`, async () => {
      const page = await open();
      const seen = await page.evaluate((level, between) => {
        loadLevel(level);
        const seen = [];
        for (let gameOver = 0; gameOver < 3; gameOver++) {
          if (between) {
            player.x = checkpoints[0].x;
            player.y = checkpoints[0].y - player.height;
            frame();
          }
          const reached = gameState.checkpoint;
          for (let life = 0; life < 2; life++) {
            fallRight();
            runFrames(30 / 60);
          }
          fallRight();
          const message = texts().filter(t => t.startsWith('Starting Level'));
          runFrames(90 / 60);
          seen.push({
            reached,
            message,
            phase: gameState.phase,
            level: gameState.level,
            lives: gameState.lives,
            checkpoint: gameState.checkpoint,
            flags: checkpoints.filter(cp => cp.reached).length,
            atStart: player.x === LEVELS[level].startX,
          });
        }
        return seen;
      }, level, between);
      const restarted = {
        reached: between ? 0 : -1,
        message: [`Starting Level ${level + 1}`],
        phase: 'playing', level, lives: 3, checkpoint: -1, flags: 0, atStart: true,
      };
      assert.deepEqual(seen, [restarted, restarted, restarted]);
    });
  }
}

test('jump by key or touch does nothing during the pause', async () => {
  const page = await open({ viewport: PHONE });
  const s = await page.evaluate(() => {
    fallRight();
    const before = snapshot();
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }));
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp' }));
    document.getElementById('btnJump').dispatchEvent(new Event('touchstart', { cancelable: true }));
    runFrames(1 / 60);
    return { touch: isTouchDevice, same: snapshot() === before, phase: gameState.phase };
  });
  assert.ok(s.touch, 'touch controls not active');
  assert.equal(s.phase, 'dying');
  assert.ok(s.same, 'the player changed during the pause');
});

test('R during the pause restarts at once with three lives and no second death', async () => {
  const page = await open();
  const s = await page.evaluate(() => {
    dieOnSpike();
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyR' }));
    const now = { phase: gameState.phase, lives: gameState.lives };
    runFrames(1);
    return { now, later: { phase: gameState.phase, lives: gameState.lives } };
  });
  assert.deepEqual(s.now, { phase: 'playing', lives: 3 });
  assert.deepEqual(s.later, { phase: 'playing', lives: 3 });
});

test('a death during the blinking grace time still draws the character', async () => {
  const page = await open();
  const s = await page.evaluate(() => {
    player.invincible = 13; // ticks to 12: a hidden blink frame
    let images = 0;
    const drawImage = ctx.drawImage.bind(ctx);
    ctx.drawImage = (...a) => { if (a[0] === avatar) images++; return drawImage(...a); };
    fallRight();
    return { images, invincible: player.invincible, phase: gameState.phase };
  });
  assert.equal(s.phase, 'dying');
  assert.equal(Math.floor(s.invincible / 6) % 2, 0, 'not a hidden blink frame');
  assert.equal(s.images, 1);
});
