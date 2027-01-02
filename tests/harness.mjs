// Runs the real game in headless Chrome with a hand-cranked clock, so tests are repeatable.
import { existsSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import { serve } from '../tools/serve.mjs';

const CHROME = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(p => p && existsSync(p));

export async function launch() {
  if (!CHROME) throw new Error('Chrome not found. Set CHROME_PATH.');
  const server = await serve();
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--mute-audio', '--autoplay-policy=document-user-activation-required'] });
  return {
    // Each page gets its own storage. Pass another page's `context` to share its saved progress.
    // `init` runs in the page before the game loads.
    async open({ viewport = { width: 1280, height: 720 }, blockAvatar = false, context, init } = {}) {
      context ??= await browser.createBrowserContext();
      const page = await context.newPage();
      page.errors = [];
      page.on('pageerror', e => page.errors.push(e.message));
      await page.setViewport(viewport);
      await page.evaluateOnNewDocument(() => {
        let callback = null;
        let now = 0;
        window.requestAnimationFrame = f => { callback = f; return 1; };
        // Run `seconds` of screen refreshes at `hz`, exactly as a browser would
        window.runFrames = (seconds, hz = 60) => {
          for (let i = 0; i < Math.round(seconds * hz); i++) {
            now += 1000 / hz;
            const f = callback;
            callback = null;
            f?.(now);
          }
        };
      });
      if (init) await page.evaluateOnNewDocument(init);
      if (blockAvatar) {
        await page.setRequestInterception(true);
        page.on('request', r => (r.url().endsWith('avatar.png') ? r.abort() : r.continue()));
      }
      await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
      await page.evaluate(() => runFrames(1 / 60)); // the first frame only starts the clock
      return page;
    },
    async close() {
      const chrome = browser.process();
      await browser.close();
      // Helpers that Chrome leaves running can hold its output open, which would keep this test file from ending
      for (const pipe of chrome.stdio) pipe?.destroy();
      server.close();
    },
  };
}
