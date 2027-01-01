---
name: propose
description: Run the product manager and dev lead to produce or revise game proposals for Ben to review. Use when asked for new ideas, product proposals, or to act on review feedback.
---
Argument (optional): a theme, or how many ideas. Default two, never more than three.

1. Run `npm run --silent review -- --list`. If any proposal is `changes_requested`, this run revises those and adds nothing new. If three or more are `ready`, stop and ask Ben to review them first.
2. Run the `product-manager` agent to write or revise proposals. Pass on any theme and Ben's notes word for word.
3. Run the `dev-lead` agent on those proposals.
4. Run `product-manager` again to answer the dev lead.
5. Run `dev-lead` a final time to update its verdict. Stop here even if they disagree.
6. Run `npm run --silent review -- --check`, then tell Ben the titles and verdicts and to open `npm run review`.

Run the steps in order, not in parallel. Never approve a proposal, edit `proposals/decisions.json`, or start building.
