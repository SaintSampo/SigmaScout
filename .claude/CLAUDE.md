# SigmaScout

An FRC match prediction site (sigmascout.org) for students, mentors and scouts. It shows teams,
events and predictions the way Statbotics does, with honest uncertainty: ratings read `X ± Y`
(one standard deviation), and every algorithm's accuracy is measured and published.

**Core value:** predictions that are measurably better than Statbotics, on pages that load fast.

## How it fits together

- `apps/web`: React 19 + Vite + Tailwind 4 single page app on Cloudflare Pages. TanStack Router
  (URL search params hold all shareable state), TanStack Query, charts drawn as plain SVG. It only reads
  precomputed JSON from R2 at `data.sigmascout.org`.
- `apps/worker`: one Cloudflare Worker. A cron every minute plus a TBA webhook fold new match
  results, keep per team state in D1, and rewrite the affected JSON in R2.
- `packages/core`: the algorithms (`opr`, `epa`, `spr`), ranking points, district points and Locks.
- `packages/client`: what the browser computes and the scripts replay: the Locks ledger logic
  (`locks/`) and the simulation inputs and Worker message shapes (`simulation/`). No React.
- `packages/spr`: the research copy of SPR and its frozen parameters.
- `packages/wire`: the published file shapes and the logic the Worker and the browser share with
  the publisher. Nothing in it may need Node.
- `packages/ingest`: the TBA client and schemas, and the local SQLite corpus
  (`db.ts`, `data/corpus.sqlite`).
- `packages/harness`: offline only. Walk forward replay, scoring, and the publishers to R2
  (`publish.ts` for seasons, `publishDistricts.ts` for districts).
- `scripts/`: operations (publish, prune, rebaseline), verification, and backtests.

Published algorithm ids are `opr`, `epa` and `spr`. SPR is the premier algorithm.

## Commands

- `pnpm test` and `pnpm typecheck` from the repo root. Also run `pnpm --filter web typecheck`:
  the root typecheck does not cover `apps/web`.
- `pnpm test:corpus` runs the Locks walks and pricing replays that need the local corpus and local district
  artifacts. `pnpm test` skips them. It takes about 30 minutes; run it after a Locks change.
- `pnpm --filter web dev` / `build` for the site. Pushing to `main` deploys it.
- A push to `main` that touches the Worker deploys it from CI, unless an algorithm version
  changed. Then the deploy is part of `pnpm rebaseline`. `pnpm worker:deploy` does it by hand.
- `pnpm ingest`, `pnpm publish:seasons`, `pnpm rebaseline` for the offline pipeline.
- After every push, check CI with `gh run list`.

## Rules

**Secrets.** `.env` holds live credentials. Never `Read`, `cat`, `echo` or otherwise print it or
any value from it, and never put a secret in a command, log line, test name or commit message.
Let tools load it (`tsx --env-file=.env ...`). To check a key is set, test presence and length
only. To copy it, `cp` by path.

**Evaluation.** All prediction scoring is walk forward: predict, then update. Never tune on the
data a number is reported on.

**Model changes.**
- Ship a model change only when winner accuracy and Brier both improve.
- Any change to published numbers ships under a new algorithm version.
- Improve the model itself. Never blend or ensemble EPA with SPR.
- Never give a model more hidden structure than its observations can pin down. An earlier
  per team model with four hidden parts collapsed because it only ever saw alliance scores.
- Closed, do not propose again: gradient boosted models, elimination match weighting, the PCM
  model, further BPR tuning, folding matches in the browser.

**Publishing.**
- Never run a full rebaseline or republish during a live event.
- Deploy the Worker before a republish that changes the state shape.
- Verify a site deploy with a real browser or an `Origin` header; plain curl can look healthy
  while the site is broken.

**Product.**
- Page load speed is the top priority. Ship compact precomputed data; do not recompute a season
  in the browser.
- A chance never displays as 100%; it caps at 99%.
- Write user facing copy in very plain words and short sentences.
- No code or values from before the v3 rebuild (git tag `v2-poc`) may be consulted or ported.

**Records.** `docs/models`, `docs/data` and `docs/records` hold dated measurement records.
Some cite files under `.planning/`. That folder is gone from the tree. It is kept at git tag
`planning-archive`. Open work is listed in `docs/todo`.

**Code.** Keep it small. Comments explain why the code is the way it is, never its history,
and never cite task or phase ids.

## UI

Load the `sketch-findings-sigmascout` skill before building or changing UI. It holds the tier
palette and its accessibility limits, the rules for drawing uncertainty, and chart craft notes.
