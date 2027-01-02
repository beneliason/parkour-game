// Each level is timed, and the fastest finish is remembered.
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

// Installs helpers in the page
function setup() {
  window.key = code => document.dispatchEvent(new KeyboardEvent('keydown', { code }));
  window.keyUp = code => document.dispatchEvent(new KeyboardEvent('keyup', { code }));
  window.touch = (id, type = 'touchstart') => document.getElementById(id).dispatchEvent(new Event(type, { cancelable: true }));
  window.steps = n => { for (let i = 0; i < n; i++) step(); };
  window.fall = () => { player.x = 1000; player.y = 700; player.vy = 5; step(); };
  window.moving = () => platforms.filter(p => p.type === 'moving').map(p => [p.x, p.y]);

  // Every text on the next frame, with its size and edges in canvas pixels
  window.drawnText = () => {
    const drawn = [];
    const fillText = ctx.fillText;
    ctx.fillText = (text, x, y) => {
      const { width, actualBoundingBoxAscent: up, actualBoundingBoxDescent: down } = ctx.measureText(text);
      const left = ctx.textAlign === 'center' ? x - width / 2 : x;
      drawn.push({ text, size: Number(ctx.font.match(/(\d+)px/)[1]), left, right: left + width, top: y - up, bottom: y + down });
      fillText.call(ctx, text, x, y);
    };
    render();
    ctx.fillText = fillText;
    return drawn;
  };
  // Finishes the level with the clock at `seconds`, and returns the result on screen
  window.finishIn = seconds => {
    gameState.runStarted = true;
    gameState.runSteps = Math.round(seconds * 60) - 1;
    player.x = FINISH_X + 80;
    player.y = 200;
    step();
    return drawnText().map(d => d.text).filter(t => /^(Time|Best|New best|First finish)/.test(t));
  };
  window.menuTimes = () => {
    openMenu();
    const times = levelBtns.map(b => b.querySelector('.best-time').textContent);
    closeMenu();
    return times;
  };
}

async function open(options) {
  const page = await game.open(options);
  await page.evaluate(setup);
  return page;
}

for (const [name, start] of Object.entries({
  'the right arrow': () => key('ArrowRight'),
  'the A key': () => key('KeyA'),
  Space: () => key('Space'),
  'the touch arrow': () => touch('btnLeft'),
  'the touch jump button': () => touch('btnJump'),
})) {
  test(`the clock waits for the first move or jump: ${name}`, async () => {
    const page = await open({ viewport: PHONES['phone-landscape'] });
    assert.equal(await page.evaluate(() => { steps(60); return gameState.runSteps; }), 0);
    await page.evaluate(start);
    const s = await page.evaluate(() => {
      steps(10);
      const moving = gameState.runSteps;
      for (const code of ['ArrowRight', 'KeyA']) keyUp(code);
      touch('btnLeft', 'touchend');
      steps(20);
      return { moving, afterLettingGo: gameState.runSteps };
    });
    assert.deepEqual(s, { moving: 10, afterLettingGo: 30 });
  });
}

test('the clock stops in the menu and the death pause, and a checkpoint return keeps the time', async () => {
  const page = await open();
  const s = await page.evaluate(() => {
    const seen = {};
    key('Space');
    steps(20);
    key('KeyL');
    steps(50);
    seen.menu = gameState.runSteps;
    key('KeyL');
    gameState.checkpoint = 0;
    fall();
    seen.death = [gameState.phase, gameState.runSteps];
    steps(29);
    seen.pause = [gameState.phase, gameState.runSteps];
    step();
    seen.back = [gameState.phase, gameState.runSteps];
    steps(10);
    seen.later = gameState.runSteps;
    return seen;
  });
  assert.deepEqual(s, { menu: 20, death: ['dying', 21], pause: ['dying', 21], back: ['playing', 21], later: 31 });
});

for (const [name, act] of Object.entries({
  R: () => key('KeyR'),
  'a death before any checkpoint': () => { fall(); steps(30); },
  'a game over': () => { gameState.checkpoint = 0; gameState.lives = 1; fall(); steps(90); },
  'picking the level': () => { key('KeyL'); levelBtns[1].click(); },
  'finishing the level before': () => { loadLevel(0); steps(25); finishIn(30); steps(119); }, // the finishing step is the first of 120
})) {
  test(`${name} sets the clock to zero and puts moving platforms back`, async () => {
    const page = await open({ init: () => localStorage.setItem('parkour.furthestLevel', '4') });
    const before = await page.evaluate(() => {
      startLevel(1);
      window.first = moving();
      key('Space');
      steps(47);
      return { steps: gameState.runSteps, moved: moving().every(([x, y], i) => x !== first[i][0] || y !== first[i][1]) };
    });
    assert.deepEqual(before, { steps: 47, moved: true });
    await page.evaluate(act);
    const s = await page.evaluate(() => {
      const now = { level: gameState.level, phase: gameState.phase, steps: gameState.runSteps, platforms: moving() };
      steps(30); // still waiting for a move
      return { now, first, later: gameState.runSteps };
    });
    assert.deepEqual(s.now, { level: 1, phase: 'playing', steps: 0, platforms: s.first });
    assert.equal(s.later, 0);
  });
}

test('first, slower, equal and faster finishes show the right text and keep the best, also after a reload', async () => {
  const page = await open();
  const seen = await page.evaluate(() => [48.3, 50, 48.3, 45.1].map(seconds => {
    loadLevel(0);
    return [...finishIn(seconds), menuTimes()[0]];
  }));
  assert.deepEqual(seen, [
    ['Time 48.3', 'First finish', 'Best 48.3'],
    ['Time 50.0', 'Best 48.3', 'Best 48.3'],
    ['Time 48.3', 'Best 48.3', 'Best 48.3'],
    ['Time 45.1', 'New best!', 'Best 45.1'],
  ]);
  const context = page.browserContext();
  await page.close(); // closed while still on the 'Level complete' screen

  const later = await open({ context });
  const s = await later.evaluate(() => {
    const menu = menuTimes();
    loadLevel(0);
    return { menu, slower: finishIn(46) };
  });
  assert.deepEqual(s, { menu: ['Best 45.1', '', '', ''], slower: ['Time 46.0', 'Best 45.1'] });
});

test('a finish that looks the same on screen is not a new best', async () => {
  const page = await open();
  const seen = await page.evaluate(() => [1802, 1800, 1794].map(n => { loadLevel(0); return finishIn(n / 60); }));
  assert.deepEqual(seen, [['Time 30.0', 'First finish'], ['Time 30.0', 'Best 30.0'], ['Time 29.9', 'New best!']]);
});

test('each level keeps its own time, and a faster time from another tab is not lost', async () => {
  const page = await open();
  const other = await open({ context: page.browserContext() });
  await other.evaluate(() => { finishIn(40); });
  const s = await page.evaluate(() => {
    const slower = finishIn(41);
    loadLevel(2);
    finishIn(60.5);
    return { slower, menu: menuTimes() };
  });
  assert.deepEqual(s, { slower: ['Time 41.0', 'Best 40.0'], menu: ['Best 40.0', '', 'Best 60.5', ''] });
});

test('with blocked storage, best times last until the page is closed', async () => {
  const page = await open({ init: () => Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } }) });
  const s = await page.evaluate(() => {
    const before = menuTimes();
    const first = finishIn(40);
    loadLevel(0);
    return { before, first, faster: finishIn(39), after: menuTimes() };
  });
  assert.deepEqual(s, {
    before: ['', '', '', ''],
    first: ['Time 40.0', 'First finish'],
    faster: ['Time 39.0', 'New best!'],
    after: ['Best 39.0', '', '', ''],
  });
  assert.deepEqual(page.errors, []);
});

for (const saved of ['banana', 'null', '7', '"text"', '{}', '[0, -5, 2.5, "300"]', '[null, {}, [], true]']) {
  test(`saved ${saved}: no best time is shown, and a finish is still saved`, async () => {
    const first = await game.open();
    await first.evaluate(text => localStorage.setItem('parkour.bestTimes', text), saved);
    const page = await open({ context: first.browserContext() });
    const s = await page.evaluate(() => ({
      before: menuTimes(),
      finish: finishIn(40),
      stored: JSON.parse(localStorage.getItem('parkour.bestTimes'))[0],
    }));
    assert.deepEqual(s, { before: ['', '', '', ''], finish: ['Time 40.0', 'First finish'], stored: 400 });
    assert.deepEqual(page.errors, []);
  });
}

for (const [name, viewport] of Object.entries(PHONES)) {
  test(`${name}: the result is readable and on screen, and menu buttons with times fit`, async () => {
    const page = await open({
      viewport,
      init: () => {
        localStorage.setItem('parkour.furthestLevel', '4');
        localStorage.setItem('parkour.bestTimes', '[9999, 9999, 9999, 9999]');
      },
    });
    const dir = fileURLToPath(new URL('./screenshots/', import.meta.url));
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: `${dir}best-times-menu-${name}.png` });
    const { buttons, screen } = await page.evaluate(() => ({
      buttons: levelBtns.map(b => {
        const time = b.querySelector('.best-time');
        return {
          text: time.textContent,
          button: b.getBoundingClientRect().toJSON(),
          time: time.getBoundingClientRect().toJSON(),
          tooWide: b.scrollWidth > b.clientWidth,
        };
      }),
      screen: { width: innerWidth, height: innerHeight },
    }));
    for (const { text, button: b, time: t, tooWide } of buttons) {
      assert.equal(text, 'Best 999.9');
      assert.ok(t.height >= 13 && t.top >= b.top && t.bottom <= b.bottom && !tooWide, 'the time does not fit its button');
      assert.ok(b.left >= 0 && b.top >= 0 && b.right <= screen.width && b.bottom <= screen.height, 'off screen');
    }

    const { scale, results } = await page.evaluate(() => {
      const results = [1000, 900].map(seconds => { // slower, then faster
        startLevel(0);
        finishIn(seconds);
        return drawnText();
      });
      return { scale: canvas.getBoundingClientRect().width / canvas.width, results };
    });
    await page.screenshot({ path: `${dir}best-times-result-${name}.png` });
    for (const [i, expected] of [['Time 1000.0', 'Best 999.9'], ['Time 900.0', 'New best!']].entries()) {
      const lines = ['LEVEL COMPLETE!', ...expected, 'Loading Level 2…'].map(text => results[i].find(d => d.text === text));
      assert.ok(lines.every(Boolean), `${expected} not drawn`);
      for (const d of lines.slice(1, 3)) {
        assert.ok(d.size * scale >= 13, `${d.text}: only ${d.size * scale}px high`);
        assert.ok(d.left >= 0 && d.right <= 960 && d.top >= 0 && d.bottom <= 540, `${d.text} is off the canvas`);
      }
      lines.slice(1).forEach((d, n) => assert.ok(d.top > lines[n].bottom, `${d.text} overlaps the line above`));
    }
  });
}
