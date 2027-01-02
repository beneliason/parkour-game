import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './harness.mjs';

let game;
before(async () => { game = await launch(); });
after(() => game?.close());

const plays = (page, idx) => page.waitForFunction(i => music.playingName() === music.songs[i].name, { polling: 50, timeout: 10000 }, idx);

test('each level has its own song, and retrying a level keeps it', async () => {
  const page = await game.open();
  await page.keyboard.press('ArrowRight');
  await plays(page, 0);
  for (const level of [1, 2, 3, 0]) {
    await page.evaluate(i => loadLevel(i), level);
    await plays(page, level);
    assert.equal(await page.$eval('#trackName', e => e.textContent), await page.evaluate(i => music.songs[i].name, level));
  }
  await page.keyboard.press('KeyN');
  await plays(page, 1);
  await page.keyboard.press('KeyR');
  assert.equal(await page.evaluate(() => music.trackName() === music.songs[1].name), true);
  assert.deepEqual(page.errors, []);
});

test('a returning player hears the song for their level', async () => {
  const page = await game.open({ init: () => localStorage.setItem('parkour.furthestLevel', '3') });
  assert.equal(await page.evaluate(() => gameState.level), 2);
  assert.equal(await page.$eval('#trackName', e => e.textContent), 'Neon Rooftop Pursuit');
});

test('songs download only when needed: not before a key, not while the music is off', async () => {
  const page = await game.open();
  const asked = [];
  page.on('request', r => { if (r.url().endsWith('.m4a')) asked.push(r.url().split('/').pop()); });
  await page.evaluate(() => loadLevel(1));
  await page.keyboard.press('KeyM');
  await page.evaluate(() => loadLevel(2));
  await page.keyboard.press('ArrowRight');
  await new Promise(r => setTimeout(r, 200));
  assert.deepEqual(asked, []);
  await page.keyboard.press('KeyM');
  await plays(page, 2);
  assert.deepEqual(asked, ['neon-rooftop-pursuit.m4a']);
});

test('the game keeps running when a song cannot be downloaded', async () => {
  const page = await game.open();
  await page.evaluate(() => { window.fetch = () => Promise.reject(new Error('offline')); });
  await page.keyboard.press('ArrowRight');
  await new Promise(r => setTimeout(r, 100));
  const before = await page.evaluate(() => gameTime);
  await page.evaluate(() => runFrames(0.5));
  assert.ok(await page.evaluate(() => gameTime) > before + 0.4);
  assert.deepEqual(page.errors, []);
});

// The file repeats the start of the loop after its end, so the two places must sound the same
test('every song loops cleanly', async () => {
  const page = await game.open();
  const results = await page.evaluate(() => Promise.all(music.songs.map(async song => {
    const bytes = await (await fetch(`music/${song.file}.m4a`)).arrayBuffer();
    const audio = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(bytes);
    const d = audio.getChannelData(0);
    const a = Math.round(music.loopStart * 48000);
    const b = Math.round((music.loopStart + song.loop) * 48000);
    let ab = 0, aa = 0, bb = 0;
    for (let i = 4800; i < 19200; i++) { ab += d[a + i] * d[b + i]; aa += d[a + i] ** 2; bb += d[b + i] ** 2; }
    return { name: song.name, seconds: audio.duration, end: music.loopStart + song.loop, match: ab / Math.sqrt(aa * bb) };
  })));
  for (const r of results) {
    assert.ok(r.seconds > r.end, `${r.name} is shorter than its loop`);
    assert.ok(r.match > 0.95, `${r.name}: the loop does not line up (${r.match})`);
  }
});

test('song names do not cover the level number in a small window', async () => {
  const page = await game.open({ viewport: { width: 800, height: 500 } });
  for (const level of [0, 1, 2, 3]) {
    await page.evaluate(i => loadLevel(i), level);
    const left = await page.$eval('#musicControls', e => e.getBoundingClientRect().left);
    assert.ok(left > 450, `level ${level + 1}: the music buttons start at ${left}`);
  }
});
