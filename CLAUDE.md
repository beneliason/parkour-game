# Parkour game

Plain JavaScript canvas game with no build step. Everything in `public/` is deployed; nothing else is.

- `npm start` plays the game locally, `npm test` runs it in headless Chrome, `npm run review` opens the proposal review page.
- `PRODUCT.md` holds the goals.

## Rules for the game
- The simulation runs in fixed 1/60s steps (`step()` in `public/game.js`). Game logic belongs there, never in `render()`. Use `gameTime`, not `Date.now()`.
- Every level must be finishable. The bot in `tests/levels.test.mjs` checks this. It does not check fun.
- Touch and keyboard must both work for every feature.
- No runtime dependencies.

## Rules for changes
- Work on a branch. One bug or proposal per pull request. A person merges; merging to `main` does not deploy; the Release button does.
- Run `npm test` before finishing. Never weaken or delete a test to make it pass; say so if you think a test is wrong.
- Record a known bug as a test marked `todo`. When you fix it, remove the mark.

## Proposals
- `/propose` runs the product manager and dev lead. They write `proposals/NNN-name.json`.
- Ben's own bug reports and feature requests are added on the board. The product manager and dev lead (`tools/review/ideas.mjs`) turn each into a proposal, and Ben still approves it.
- `proposals/decisions.json` holds Ben's decisions and is written only by the review page. Agents must never edit it.
- Approving on the review page starts a builder (`tools/review/builder.mjs`) on a local `build/NNN-name` branch: build, automated tests, dev lead review, then Ben tests it and approves adding it to the current local branch. Nothing is pushed.
- Ben's Release button (`tools/review/release.mjs`) pushes, opens a pull request, waits for its tests, merges, deploys `public/` to Railway from this computer and checks the live site. Agents never press it.
- Work done by hand or in another session shows up under "Your own changes" (`tools/review/outside.mjs`). Ben checks it, plays it and adds it there. Clashes, failing tests and failed release checks get a "Let Claude fix it" button; the fix is made in a temporary copy and Ben plays it before it joins the game.
- Build a proposal only if `npm run --silent review -- --list` shows it as `approved`. Editing an approved proposal cancels its approval. Only the dev lead runs `--sign-off`, and Ben cannot decide without it.
