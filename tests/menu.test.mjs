// Saved progress and the level menu.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launch } from './harness.mjs';

let game;
before(async () => { game = await launch(); });
after(() => game?.close());

const PHONES = {
  'phone-landscape': { width: 844, height: 390, hasTouch: true, isMobile: true },
  'phone-portrait': { width: 390, height: 844, hasTouch: true, isMobile: true },
};

// Runs before the game loads, as if Level 3 had been reached on an earlier visit
const reachedLevel3 = () => localStorage.setItem('parkour.furthestLevel', '3');

const finishLevel = page => page.evaluate(() => {
  player.x = FINISH_X + 80;
  player.y = 200;
  runFrames(1 / 60);
  return gameState.phase;
});

const menu = page => page.evaluate(() => ({
  open: menuOpen,
  visible: levelMenu.getBoundingClientRect().height > 0,
  selected: document.activeElement.textContent.trim(),
  locked: levelBtns.filter(b => b.disabled).map(b => b.textContent),
}));

const state = page => page.evaluate(() => ({
  open: menuOpen,
  level: gameState.level,
  lives: gameState.lives,
  checkpoint: gameState.checkpoint,
  failCount: gameState.failCount,
  phase: gameState.phase,
  invincible: player.invincible,
}));

const fresh = level => ({
  open: false, level, lives: 3, checkpoint: -1, failCount: 0, phase: 'playing', invincible: 0,
});

const atStart = page => page.evaluate(() => player.x === LEVELS[gameState.level].startX);

const snapshot = page => page.evaluate(() => JSON.stringify({
  gameTime, gameState, platforms, camera, particles, player,
}));

const noProgress = {
  'no saved progress': undefined,
  'blocked storage': () => Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } }),
  'saved text': () => localStorage.setItem('parkour.furthestLevel', 'banana'),
  'saved -1': () => localStorage.setItem('parkour.furthestLevel', '-1'),
  'saved 99': () => localStorage.setItem('parkour.furthestLevel', '99'),
  'saved 2.5': () => localStorage.setItem('parkour.furthestLevel', '2.5'),
};
for (const [name, init] of Object.entries(noProgress)) {
  test(`${name}: the game starts in Level 1 with no menu`, async () => {
    const page = await game.open({ init });
    assert.deepEqual(await state(page), fresh(0));
    assert.equal((await menu(page)).visible, false);
    assert.ok(await page.evaluate(() => { runFrames(0.5); return gameTime; }) > 0.4);
    assert.deepEqual(page.errors, []);
  });
}

test('with blocked storage, progress lasts until the page is closed', async () => {
  const page = await game.open({ init: noProgress['blocked storage'] });
  await finishLevel(page);
  await page.keyboard.press('KeyL');
  assert.deepEqual((await menu(page)).locked, ['Level 3', 'Level 4']);
  assert.deepEqual(page.errors, []);
});

for (const how of ['Enter', 'Space', 'tap']) {
  test(`finish Level 1 and come back: one ${how} starts Level 2`, async () => {
    const viewport = how === 'tap' ? PHONES['phone-portrait'] : undefined;
    const first = await game.open({ viewport });
    assert.equal(await finishLevel(first), 'levelComplete');
    const context = first.browserContext();
    await first.close(); // closed while still on the 'Level complete' screen

    const page = await game.open({ viewport, context });
    assert.deepEqual(await menu(page), {
      open: true, visible: true, selected: 'Level 2', locked: ['Level 3', 'Level 4'],
    });
    if (how === 'tap') await page.tap('.level-btn:nth-child(2)');
    else await page.keyboard.press(how);
    assert.deepEqual(await state(page), fresh(1));
    assert.ok(await atStart(page));
    assert.equal((await menu(page)).visible, false);
  });
}

test('locked levels never start', async () => {
  const page = await game.open();
  await page.click('#levelsBtn');
  for (const n of [2, 3, 4]) await page.click(`.level-btn:nth-child(${n})`);
  const s = await state(page);
  assert.equal(s.open, true);
  assert.equal(s.level, 0);
});

test('clicking beside the buttons keeps the selection', async () => {
  const page = await game.open({ init: reachedLevel3 });
  await page.mouse.click(20, 400);
  assert.equal((await menu(page)).selected, 'Level 3');
});

test('replaying an earlier level keeps later levels unlocked', async () => {
  const page = await game.open({ init: reachedLevel3 });
  await page.click('.level-btn:nth-child(1)');
  await finishLevel(page);
  await page.keyboard.press('KeyL');
  assert.deepEqual((await menu(page)).locked, ['Level 4']);
  assert.equal(await page.evaluate(() => localStorage.getItem('parkour.furthestLevel')), '3');
});

test('the open menu freezes the game and ignores jump, R and arrow keys', async () => {
  const page = await game.open({ viewport: PHONES['phone-landscape'] });
  await page.evaluate(() => { keys.ArrowRight = true; runFrames(0.1); gameState.lives = 2; });
  await page.keyboard.press('KeyL');
  const before = await snapshot(page);
  await page.evaluate(() => {
    for (const code of ['Space', 'ArrowUp', 'KeyW', 'KeyR', 'ArrowLeft', 'ArrowRight']) {
      document.dispatchEvent(new KeyboardEvent('keydown', { code }));
    }
    document.getElementById('btnJump').dispatchEvent(new Event('touchstart', { cancelable: true }));
    runFrames(1);
  });
  assert.equal(await snapshot(page), before);
  await page.keyboard.press('KeyL');
  assert.equal(await snapshot(page), before, 'closing changed the game');
  assert.deepEqual(await page.evaluate(() => Object.keys(keys).filter(k => keys[k])), []);
  assert.ok(await page.evaluate(() => { const t = gameTime; runFrames(0.5); return gameTime - t; }) > 0.4);
});

for (const level of [0, 1, 2]) {
  test(`picking Level ${level + 1} while playing Level 2 starts it fresh`, async () => {
    const page = await game.open({ init: reachedLevel3 });
    await page.evaluate(() => {
      startLevel(1);
      gameState.failCount = 2;
      gameState.lives = 1;
      gameState.checkpoint = 0;
      respawnAtCheckpoint();
    });
    await page.click('#levelsBtn');
    await page.click(`.level-btn:nth-child(${level + 1})`);
    assert.deepEqual(await state(page), fresh(level));
    assert.ok(await atStart(page));
  });
}

test('three game overs on a picked level still send the player to Level 1', async () => {
  const page = await game.open({ init: reachedLevel3 });
  await page.keyboard.press('Enter');
  const levels = await page.evaluate(() => {
    const levels = [];
    for (let gameOver = 0; gameOver < 3; gameOver++) {
      for (let life = 0; life < 3; life++) handleDeath();
      levels.push(gameState.level);
    }
    return levels;
  });
  assert.deepEqual(levels, [2, 2, 0]);
});

for (const how of ['Space', 'click']) {
  test(`opened during play, Close is selected; after closing by ${how}, Space jumps`, async () => {
    const page = await game.open();
    await page.evaluate(() => runFrames(1)); // land on the first platform
    await page.click('#levelsBtn');
    assert.equal((await menu(page)).selected, 'Close');
    if (how === 'click') await page.click('#closeMenuBtn');
    else await page.keyboard.press(how);
    const jumps = () => page.evaluate(() => player.jumpsLeft);
    assert.equal((await menu(page)).open, false);
    assert.equal(await jumps(), 3);
    await page.keyboard.press('Space');
    assert.equal(await jumps(), 2);
    assert.equal((await menu(page)).open, false);
  });
}

test('the menu pauses the death freeze, and closing it carries on', async () => {
  const page = await game.open();
  await page.evaluate(() => { startDeath(); runFrames(0.1); });
  await page.keyboard.press('KeyL');
  const before = await snapshot(page);
  await page.evaluate(() => runFrames(2));
  assert.equal(await snapshot(page), before);
  await page.keyboard.press('KeyL');
  await page.evaluate(() => runFrames(0.5));
  const s = await state(page);
  assert.equal(s.phase, 'playing');
  assert.equal(s.lives, 2);
});

test('picking a level during the death freeze cancels the death', async () => {
  const page = await game.open();
  await page.evaluate(() => { startDeath(); runFrames(0.1); });
  await page.click('#levelsBtn');
  await page.click('.level-btn:nth-child(1)');
  assert.deepEqual(await state(page), fresh(0));
  await page.evaluate(() => runFrames(1));
  assert.equal((await state(page)).lives, 3);
});

for (const [name, viewport] of Object.entries(PHONES)) {
  test(`${name}: Levels is clear of other controls and menu buttons are big enough`, async () => {
    const page = await game.open({ viewport, init: reachedLevel3 });
    const dir = fileURLToPath(new URL('./screenshots/', import.meta.url));
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: `${dir}menu-${name}.png` });

    const { buttons, screen } = await page.evaluate(() => ({
      buttons: [...levelBtns, closeMenuBtn].map(b => b.getBoundingClientRect().toJSON()),
      screen: { width: innerWidth, height: innerHeight },
    }));
    for (const b of buttons) {
      assert.ok(b.height >= 44, `only ${b.height}px high`);
      assert.ok(b.left >= 0 && b.top >= 0 && b.right <= screen.width && b.bottom <= screen.height, 'off screen');
    }

    await page.tap('#closeMenuBtn');
    const { levels, others } = await page.evaluate(() => {
      const rect = id => document.getElementById(id).getBoundingClientRect().toJSON();
      const c = canvas.getBoundingClientRect();
      const scale = c.width / canvas.width;
      const hearts = {
        left: c.left + 12 * scale, right: c.left + 76 * scale, top: c.top + 10 * scale, bottom: c.top + 34 * scale,
      };
      const others = { hearts };
      for (const id of ['btnLeft', 'btnRight', 'btnJump', 'muteBtn', 'nextTrackBtn']) others[id] = rect(id);
      return { levels: rect('levelsBtn'), others };
    });
    assert.ok(levels.left >= 0 && levels.width > 0);
    for (const [id, o] of Object.entries(others)) {
      assert.ok(o.right > o.left, `${id} is not shown`);
      const apart = levels.right <= o.left || levels.left >= o.right || levels.bottom <= o.top || levels.top >= o.bottom;
      assert.ok(apart, `Levels overlaps ${id}`);
    }
    await page.tap('#levelsBtn');
    assert.equal((await menu(page)).selected, 'Close');
  });
}
