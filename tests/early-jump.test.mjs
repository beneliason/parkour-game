// A jump pressed just before landing, with none left, happens on landing.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './harness.mjs';

let game;
before(async () => { game = await launch(); });
after(() => game?.close());

const PHONE = { width: 844, height: 390, hasTouch: true, isMobile: true };

// Installs helpers in the page. Every drop is identical, so a press can be timed from the landing.
function setup() {
  window.key = (code = 'Space', repeat = false) => document.dispatchEvent(new KeyboardEvent('keydown', { code, repeat }));
  window.touch = () => document.getElementById('btnJump').dispatchEvent(new Event('touchstart', { cancelable: true }));
  window.steps = n => { for (let i = 0; i < n; i++) step(); };

  // In the air above one wide platform, with all three jumps used
  window.drop = (type = 'normal', axis = 'y') => {
    gameTime = 0;
    loadLevel(0);
    const p = { type, x: -2000, y: 400, width: 9999, height: 20 };
    if (type === 'moving') Object.assign(p, { axis, ox: p.x, oy: p.y, dx: 0, dy: 0, range: 70, speed: 2, phase: 1 });
    if (type === 'crumble') Object.assign(p, { crumbleState: 'solid', crumbleTimer: 0, fallVy: 0, _origY: p.y });
    platforms = [p];
    spikes = []; checkpoints = []; FINISH_X = 1e9;
    player.y = 250;
    for (let i = 0; i < 3; i++) key();
    if (player.jumpsLeft !== 0) throw new Error('jumps not used');
  };
  // Steps until the player is on the ground
  window.land = () => {
    let n = 0;
    while (!player.onGround) { if (++n > 300) throw new Error('never landed'); step(); }
    return n;
  };
  // Drop and stop with `early` steps to go; the last of them is the landing
  window.dropUntil = (early, ...platform) => {
    drop(...platform);
    const n = land();
    drop(...platform);
    steps(n - early);
  };
  window.path = n => Array.from({ length: n }, () => { step(); return [player.x, player.y, player.vy, player.jumpsLeft]; });
}

async function open(options) {
  const page = await game.open(options);
  await page.evaluate(setup);
  return page;
}

for (const how of ['key', 'touch']) {
  test(`by ${how}: a press up to 6 steps before landing jumps on landing, 7 does nothing`, async () => {
    const page = await open({ viewport: PHONE });
    const seen = await page.evaluate(how => [1, 2, 3, 4, 5, 6, 7].map(early => {
      dropUntil(early);
      window[how]();
      steps(early - 1);
      const waited = player.jumpsLeft === 0 && !player.onGround;
      step();
      return { early, waited, vy: player.vy, jumpsLeft: player.jumpsLeft };
    }), how);
    assert.deepEqual(seen, [1, 2, 3, 4, 5, 6, 7].map(early => (
      early <= 6 ? { early, waited: true, vy: -13, jumpsLeft: 2 } : { early, waited: true, vy: 0, jumpsLeft: 3 }
    )));
  });
}

for (const platform of [['normal'], ['moving', 'x'], ['moving', 'y'], ['crumble']]) {
  test(`${platform.join(' ')} platform: an early jump is the same as one pressed on landing`, async () => {
    const page = await open();
    const s = await page.evaluate(platform => {
      dropUntil(0, ...platform);
      key();
      const usual = path(90); // long enough to come back down
      dropUntil(6, ...platform);
      key();
      steps(6);
      return { usual, early: path(90) };
    }, platform);
    assert.deepEqual(s.early, s.usual);
    assert.ok(s.early[0][2] < 0, 'did not jump');
    assert.equal(s.early[0][3], 2);
  });
}

test('an early press jumps only once', async () => {
  const page = await open();
  const s = await page.evaluate(() => {
    dropUntil(3);
    key();
    steps(3);
    const jumped = player.vy;
    steps(90);
    return { jumped, vy: player.vy, onGround: player.onGround, jumpsLeft: player.jumpsLeft };
  });
  assert.deepEqual(s, { jumped: -13, vy: 0, onGround: true, jumpsLeft: 3 });
});

test('on a bouncy platform the bounce is unchanged and no jump is used or added', async () => {
  const page = await open();
  const s = await page.evaluate(() => {
    dropUntil(6, 'bouncy');
    const usual = path(50);
    const early = [1, 2, 3, 4, 5, 6].map(n => {
      dropUntil(n, 'bouncy');
      key();
      return path(44 + n);
    });
    return { usual, early };
  });
  assert.equal(s.usual[5][2], -18, 'did not bounce');
  assert.ok(s.usual.every(([, , , jumpsLeft]) => jumpsLeft === 0));
  s.early.forEach((path, i) => assert.deepEqual(path, s.usual.slice(5 - i), `pressed ${i + 1} steps early`));
});

test('holding the jump key through a landing does not jump again', async () => {
  const page = await open();
  const s = await page.evaluate(() => {
    const hold = n => { for (let i = 0; i < n; i++) { key('Space', true); step(); } };
    const now = () => ({ vy: player.vy, onGround: player.onGround, jumpsLeft: player.jumpsLeft });
    dropUntil(20);
    key();
    hold(20);
    const tooEarly = now();
    dropUntil(3);
    key();
    hold(3);
    const jumped = player.vy;
    hold(90);
    return { tooEarly, jumped, nextLanding: now() };
  });
  const standing = { vy: 0, onGround: true, jumpsLeft: 3 };
  assert.deepEqual(s, { tooEarly: standing, jumped: -13, nextLanding: standing });
});

for (const [name, act] of Object.entries({
  'a death': () => { player.y = 700; steps(31); },
  'a death after a checkpoint': () => {
    checkpoints = [{ x: 740, y: 400, reached: true }];
    gameState.checkpoint = 0;
    player.y = 700;
    steps(31);
  },
  R: () => key('KeyR'),
  'picking a level': () => { key('KeyL'); levelBtns[0].click(); },
  'opening and closing the menu': () => { key('KeyL'); key('KeyL'); },
})) {
  test(`a waiting press is gone after ${name}`, async () => {
    const page = await open();
    assert.equal(await page.evaluate(() => { dropUntil(3); key(); return player.jumpBuffer; }), 6);
    await page.evaluate(act);
    const s = await page.evaluate(() => {
      const waiting = player.jumpBuffer;
      let jumped = false;
      for (let i = 0; i < 60; i++) { step(); jumped ||= player.vy < 0; }
      return { waiting, jumped, onGround: player.onGround, jumpsLeft: player.jumpsLeft, phase: gameState.phase, menuOpen };
    });
    assert.deepEqual(s, { waiting: 0, jumped: false, onGround: true, jumpsLeft: 3, phase: 'playing', menuOpen: false });
  });
}

test('landing on the finish with a press waiting completes the level', async () => {
  const page = await open();
  const s = await page.evaluate(() => {
    const start = x => {
      loadLevel(0);
      platforms = platforms.filter(p => p.isFinish);
      spikes = []; checkpoints = [];
      player.x = x;
      player.y = platforms[0].y - player.height - 60;
      player.jumpsLeft = 0;
    };
    start(FINISH_X + 10); // short of the finish line, to time the landing
    const n = land();
    start(FINISH_X + 51 - n * MOVE_SPEED); // cross the line on the same step as landing
    keys.ArrowRight = true;
    steps(n - 3);
    key();
    steps(2);
    const before = gameState.phase;
    step();
    const landed = { phase: gameState.phase, onGround: player.onGround, vy: player.vy, jumpsLeft: player.jumpsLeft };
    keys.ArrowRight = false;
    steps(121);
    return { before, landed, next: { level: gameState.level, phase: gameState.phase, jumpsLeft: player.jumpsLeft } };
  });
  assert.deepEqual(s, {
    before: 'playing',
    landed: { phase: 'levelComplete', onGround: true, vy: 0, jumpsLeft: 3 },
    next: { level: 1, phase: 'playing', jumpsLeft: 3 },
  });
});

test('a press with jumps left still jumps in the air at once', async () => {
  const page = await open();
  const s = await page.evaluate(() => {
    dropUntil(3);
    player.jumpsLeft = 1;
    key();
    const now = { vy: player.vy, jumpsLeft: player.jumpsLeft };
    steps(90);
    return { now, later: { vy: player.vy, jumpsLeft: player.jumpsLeft } };
  });
  assert.deepEqual(s, { now: { vy: -13, jumpsLeft: 0 }, later: { vy: 0, jumpsLeft: 3 } });
});
