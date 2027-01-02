# Cleanup

One ranked list from the 2026-12-30 review. Work top to bottom. One item per branch, finished
before the next starts: tests green, deployed if it ships, box ticked. New things found on the
way go at the bottom of their section.

Deadline: events start in March. Backend changes past section 2 land by mid February or wait
until May.

Starting size: 981 tracked files, 328k lines. Target: about 230k with no behaviour change.

## 1. Size

- [x] Delete the skill mockups, 12 superseded baselines, `measureLocksInRange` and the four
      `recon-*` scripts. Done when: tests and typechecks pass.
- [x] Shared test kit for the worker tests: one `FakeD1Database`, one `FakeR2Bucket`, one set
      of tick fixtures, in `apps/worker/test/support`. Removed about 1,850 lines. The rest of
      the repo holds only about 900 lines of setup repeated word for word, so a wider kit is
      not worth it.
- [x] Strip task ids (the `261010-66y` form) from comments, test titles and log tags.
      1,267 removed. One lookalike is left, a data label in `publish.test.ts`.
- [x] Strip the other planning references from comments: plan file names
      (`07-11-PLAN.md`), decision ids (`D-17`, `Q-01`), phase and wave numbers. About 600
      removed in 188 files. In-file case labels in test titles (`S1`, `C3`, `Test 7`) and
      `sketch 005` style mentions are left.
- [x] Delete tests that guard removed things, read source files as text, or pin copy strings.
      155 tests and about 2,000 lines removed. Still reading files on purpose: the five import
      walkers, the secrets check, the budget block in `docs/publish-budget.md`, the
      `wrangler.toml` check and the favicon wiring test.
- [x] `scripts/measureDistrictCutoff.ts` restated logic from `useDistrictLedgerData.ts`. Both
      now import it from `packages/client/locks/ledgerRequestFacts.ts`; the copies are gone.
- [x] Remove the superseded calibration baselines (`-09g`, `-09h`) and the attribution record.
      `rp-attribution-2026-09.json` is deleted whole, with its schema and tests: nothing could
      write it any more. `docs/models/rp-attribution.md` keeps the figures. About 7,900 lines.
- [x] De-duplicate `packages/harness/publish.test.ts` and the worker `scheduled.*` tests.
      About 2,600 lines shorter, same tests. Shared pieces: `packages/harness/publishTestKit.ts`
      and `apps/worker/test/support/`.
- [x] `liveAlgorithmTier.test.ts` uses the shared tick fixtures. The `scheduled.district.test.ts`
      test flagged here as asserting nothing does assert; the flag was wrong.
- [x] Fold the four staged walk tests in `scripts/` into one corpus command. `pnpm test:corpus`
      runs their local data groups (223 tests, about 20 minutes). `pnpm test` skips those groups
      and is about 20 minutes faster. The shared gate is `scripts/localData.ts`.
- [x] The staged walk tests share `scripts/walkKit.ts`: the rule switches, `takeBacks` and the
      PNW fixture. `snapshot` and `floorDrops` stay per file; they read different things.
- [x] `applyDistrictRankings`, `applyDistrictEventState` and `buildDistrictArtifact` take a
      `nowYear` option. The two tests that broke in 2027 pass it; no test fakes the clock.
- [x] The real corpus groups in `districtPricingState.test.ts` (about 90 seconds, one near the
      30 second limit) run under `pnpm test:corpus` now.
- [x] `REBUILD_SPEC.md`, history comments in `pnpm-workspace.yaml` and `.gitignore`, one
      whitepaper format. The spec is deleted; its one lesson not already in `CLAUDE.md` moved
      there. The whitepaper keeps its `.tex` source; the built PDF is out of the repo.
- [x] Move the pure Locks logic out of `apps/web/src/components/districts`, so scripts stop
      importing the web app. It went to a new `packages/client`, not `packages/core`: this code
      reads the published page files and the rewind pricer in `packages/harness`, and core must
      not depend on the harness. `locks/` holds the ledger logic, `simulation/` the inputs and
      Worker message shapes both tabs share. `packages/client/boundary.test.ts` keeps scripts
      and packages from importing the site again.
- [x] Split `packages/harness` into wire schemas and the publisher. Move
      `scripts/publishDistricts.ts` and its three helpers in. Merge `ingest` and `corpus`.
      The 24 files the site and the Worker reach went to `packages/wire`; `packages/harness` is
      now offline only. The district publisher and its guards sit beside `publish.ts`, and the
      award history loaders it took from a measurement script are `harness/awardHistory.ts`.
      The corpus is `packages/ingest/db.ts`. `packages/wire/boundary.test.ts` holds the line.
- [ ] Archive `docs/models`, `docs/data` and most of `docs/records` to a git tag, the way
      `.planning` went. Keep one short decisions file. About 17k lines.
- [ ] `packages/nova` and `packages/spr`: the result is in core as SPR 12.0. Delete, or keep
      as one research folder.
- [ ] The Statbotics chain (about 1.8k lines) serves a page frozen since the API went down.
- [ ] The replay rig and fixture Worker (about 1.5k lines).
- [ ] One shot measurement scripts whose result is on the methodology page (about 7k lines).
- [ ] `scripts/verifyAsOfOracle.ts`: no package entry, but it measures the as-of size
      ceilings in `docs/publish-budget.md`. Keep, or fold into the publisher's dry run.
- [ ] `reports/` is 9.8 GB on disk and ignored by git. 11 docs cite paths inside it.

## 2. Backend safety

- [x] Alerts. Post to a webhook when a tick fails, any `*-failed` line is logged, a live
      event does not advance for N minutes, or a live day has no webhooks.
      Built in `apps/worker/src/alerts.ts`. Not live until the owner applies migration
      `0005_alert_marks.sql`, sets the `ALERT_WEBHOOK_URL` secret and deploys the Worker.
- [x] `rebaseline.ts` and `publish.ts` refuse to run while any event window is open, and
      require a clean tree at a pushed commit. `packages/harness/publishGuard.ts`; a window
      opening within 6 hours counts. A roster-only publish is exempt from the live check.
- [x] Rewrite `docs/worker-operations.md` as a runbook of about 300 lines. Remove
      `publish:stubs` and `publish:live-windows`, which do not exist, and fix the deploy order.
      374 lines, down from 2,313. Five dated records still cite sections that are gone.
- [x] Measure one simulated busy Saturday (30 or more events). The only busy day numbers are
      older than two fixes. `scripts/measureBusySaturday.ts`, record in
      `docs/records/busy-saturday-2027-01.md`: 38 events, all 1,572 matches folded, no failures,
      at most 742 subrequests in a tick. Local stand-ins, so times are estimates.
- [x] From that run: the first tick after a publish made 9,136 subrequests, because the seed
      resets every TBA ETag and every schedule is priced at once. The paid plan allows 10,000
      by default and up to 10 million by setting. `wrangler.toml` now sets 50,000.
- [x] From that run: every open window is polled three ways every minute through a 100 ms
      gap, so a tick with 40 windows cannot take under about 10 seconds. A roster already
      fetched is now asked about every fifth minute, which removes about a quarter of the
      day's TBA requests.
- [ ] Still open from that finding: probe windows stay open 4 days, so a finished event keeps
      its matches poll every minute. Polling a quiet event less often needs the cursor read
      moved ahead of the lease, which changes the order many tick tests pin.
- [x] From that run: a promoted probe window loses its roster ETag for one tick
      (`scheduled.ts`, the cursor read in `runProbes` is written back whole by `processEvent`).
      Left as it is: it happens once per event per season and costs one roster fetch.

## 3. Backend automation

- [x] Skip finished seasons whose inputs did not change. Their simulation files are about
      92% of the 3 hour publish. `packages/harness/presimReuse.ts`: a chained digest of each
      season's inputs, a record in R2, and a 1 in 40 rebuild check on every run. Tested on
      fixtures only. The first real publish builds everything and writes the record; time the
      second one.
- [x] Skip uploads whose content did not change. Decided against. Every page carries the run
      stamp, and `verifySubsetPublish.ts` reads that stamp to prove a publish landed, so a
      skipped page would read as stale. With sidecar reuse the saving is a few minutes of
      uploads.
- [x] Flip the manifest last, so folding is down for about a minute. The manifests are now the
      last upload and the Worker seeds itself, so folding is off only while that load runs.
      Publishing to new keys was not done: the guard already keeps a publish away from live
      events, and new keys would add a fetch to every page load.
- [x] The Worker loads its own seed when it sees a new generation. `apps/worker/src/seedLoader.ts`
      and `packages/wire/seedBundle.ts`. Tested on fakes only. Watch the first real rebaseline:
      the load is about 66,000 rows in batches of 250 and has never run against real D1.
- [x] Nightly GitHub Action: ingest, district publish, verify. Needs the corpus in R2.
      `.github/workflows/nightly.yml` and `scripts/nightly.ts`. Off until the owner creates the
      private corpus bucket and sets the secrets and the `CORPUS_BUCKET` variable.
- [x] Derive season constants and script year ranges from the rule registries.
      `packages/wire/seasons.ts`. Two numbers are still set by hand: `NEWEST_LISTED_SEASON`
      there (what is published) and `CURRENT_SEASON` in the web app (what is revealed).
- [x] Deploy the Worker from CI, migrations first. `.github/workflows/worker.yml`. It skips a
      commit that changes an algorithm version (`scripts/workerDeployGate.ts`). The owner must
      give the repository token Workers and D1 edit rights before the first run.

## 4. Backend correctness and speed

- [x] One fold function, called by the Worker and the offline replay. Delete the mirrors.
      The two mirrored pieces, RP pricing and the RP fold, are now one module,
      `packages/core/rankingPoints/matchRp.ts`, called by both. The rating fold itself was
      already the algorithm module's own `update`.
- [x] Write a match's team files in parallel. Rebuild the season team files and events list
      on a delay, not on every folding tick. Not done, on the busy Saturday numbers. A Worker
      may hold 6 connections open and the tick already runs 6 events at once, so parallel team
      writes gain nothing on a busy day. The teams list is 47% of the bytes written but little
      of the time, and delaying it needs a buffer table in D1 for the pending counts.
- [ ] Refresh tiers and percentiles in that delayed rebuild, so no republish is needed after
      an event. Needs a decision first: today a tier and a rank describe the last publish on
      purpose (`docs/records/live-merges-drop-percentiles.md`). A rebaseline after an event is
      now one command and much shorter, which may be enough.
- [x] Only if the busy Saturday test shows the need: one Durable Object as the single writer.
      It does not: 38 events, no failures, no lost fold. Look again after the first real busy
      weekend, with the alerts on.

## 5. Load speed

- [x] Route level code splitting. Today every page loads one 1.2 MB script. Drop `/kit`.
      The first script is now 285 kB (91 kB gzipped), down from 1,210 kB (348 kB). Each page
      loads its own code, and a link starts that load on hover or touch. The deploy check now
      follows page chunks, and a tab left open across a deploy reloads once.
- [x] A small published search index, so search stops loading the 1 MB teams file.
      `v1/search/<year>.json`, written by the season publish. Until the next publish writes
      it, search falls back to the teams list as before.
- [x] Draw the one rating history chart by hand and remove Recharts. The chart's code is
      5 kB, down from 333 kB. Checked in a browser at desktop and phone widths.
- [x] Preload the Inter latin font.

## 6. UI

- [x] Type scale as theme tokens with a named 13 px size. 16 px body text on phones.
      One `--type-*` scale in `theme.css`. On a phone reading text is 16 px; table cells,
      headers and small labels do not grow. `cn()` no longer drops a `text-role-*` class.
- [x] One card, one table, one chip, one button, one `X ± Y` component. Done in the shared
      parts and in teams, events, compare, methodology, search and the ribbon. Two one-offs
      kept on purpose: the virtualised teams table and the tiered `X ± Y` table cell.
- [x] Finish that in the Locks, team, event and match code. Every card, chip, table shell
      and `±` there now goes through the shared part, and no pixel text size is left. Kept by
      hand, because no shared part has their shape: the Locks week and event step cards, the
      stepper dots, the blue number cells and the show more links.
- [x] Locks: one row per team (rank, team, status with chance, earned, likely range). Tap for
      detail. Rewind behind a button. One line of counts. Open on the teams near the cutoff.
      Built for the phone list. The desktop table keeps its shape and locked teams stay
      first, as the owner asked.
- [x] Locks bugs: "161 of 160 places" for FIRST Michigan, the blue number key on a finished
      season, timeline labels cut short on phones, the key hidden on phones.
- [x] One `useLocksModel(tier)` hook for both Locks tabs.
- [x] Team page on phones: names collide with the "said" text, raw `frc2073B` keys, no key
      for the bonus circles.
- [x] Phone layouts for the event Teams and Alliances tabs and the match page.
- [x] One wording for each idea: line, cutoff and zone; slots and places; Out and Locked out.
      Say once which range each bar and number shows. The words are cutoff, places and Out.
- [x] Home: the Methodology button goes to the accuracy page. Plainer opening line.
- [x] Champ Locks counts that disagree. FIRST Michigan: a prequalified team that skipped the
      district championship was hidden from the table, so the Locked pill was one short of
      the card. A team that holds a place now stays listed. Pacific Northwest: two teams are
      level on 182 points for the last place, and every total is final. The card now says
      so. The verdict itself is unchanged: the model does not break ties.
- [ ] Break a tie on the cutoff. TBA publishes a rank that already applies the tiebreakers.
      Locked is a promise, so check that rank against what FIRST did in past seasons before
      using it. It changes published verdicts, so it needs a version bump.
- [ ] Small things seen and left: the
      header line wraps mid phrase on a phone ("The Blue / Alliance"); an unofficial event row
      is grey text at about 2.6 to 1 contrast; the rewound Champ Locks Source column wraps to
      four lines; compare and the Simulation tab print ranges with an en dash; desktop says
      Win and Loss where the phone says Won and Lost; the probe scripts in `apps/web/reports`
      still look for `.lock-status-chip`.
- [ ] Run the deployed site Playwright specs after this reaches `main`. Several were updated
      to the new wording and layout and none could be run before a deploy.

## 7. Methodology

- [x] Three tiers: How it works (keep), Reading the site (one card per thing on screen,
      linked from the UI), How we check it (validation numbers, for mentors).
      `/methodology/reading` has eight cards with stable ids, and five places in the UI link
      to them. The Locks page does not link yet: its card is `#locks-status`.
- [x] Short "What is OPR" and "What is EPA" cards. `/methodology/opr` and `/methodology/epa`.
- [x] Fix the 178 against 177 example in step 2 of How it works. The example now uses the
      live SPR 13.0 numbers and its rows add up. After an SPR version change run
      `npx tsx scripts/refreshHowItWorksExample.ts`.
- [x] Decide one sentence: the district points page says "Locked and Out are guarantees",
      and the Locks page says "Only Locked is a guarantee". Only Locked is. Any number of
      teams ahead can decline, so Out means out on points.
