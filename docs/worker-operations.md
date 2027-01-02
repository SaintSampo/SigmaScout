# Operating SigmaScout

A runbook for the live Worker and the offline publisher. Three rules come first:

- **Never run a full rebaseline or republish during a live event.**
- **Deploy the Worker before a republish that changes the state shape.** `pnpm rebaseline` does
  this in the right order.
- **Never read, print or echo `.env`.** It holds live credentials. Tools load it themselves
  (`tsx --env-file=.env`, `wrangler --env-file`).

## 1. What runs where

- **The Worker** (`apps/worker`, deployed as `sigmascout-worker`) runs a cron every minute. Each
  run is a "tick". It asks TBA about live events, folds new results for `opr`, `epa` and `spr`,
  and rewrites the pages that changed. A tick with nothing live reads one small file and stops.
- **TBA webhooks** reach the same Worker at
  `https://sigmascout-worker.jrw4561.workers.dev/tba-webhook`. A webhook starts a tick for one
  event at once. If webhooks stop, the cron still catches everything within a minute.
- **D1** (`sigmascout-state`) holds the Worker's state: algorithm state per team, event cursors,
  leases, the ingest log and alert marks.
- **R2** (`sigmascout-artifacts`) holds every page as precomputed JSON, served at
  `data.sigmascout.org`. The browser reads only R2. Page traffic never touches the Worker.
- **The offline publisher** (`packages/harness`) runs on your machine. It replays the local corpus
  (`data/corpus.sqlite`), writes every season to R2 and writes the D1 seed files. Its output is
  the authority. A rebaseline replaces whatever the Worker has built up.
- **The site** (`apps/web`) is on Cloudflare Pages at `sigmascout.org`. Pushing to `main` deploys it.

## 2. Everyday commands

Run `pnpm` commands from the repo root. Run `npx wrangler` commands from `apps/worker`.

| Command | What it does | When |
|---|---|---|
| `pnpm test` | The fast test suite. | Before every push. |
| `pnpm typecheck`, `pnpm --filter web typecheck` | Type checks. The root one does not cover the site. | Before every push. |
| `pnpm test:corpus` | The tests that need the local corpus. 20 to 30 minutes. | After a Locks change. |
| `pnpm worker:deploy` | Deploys the Worker. | After a Worker change. Never automatic. |
| `pnpm rebaseline` | Ingest, deploy, publish, seed, verify, prune. | Before and after an event weekend. Never during one. |
| `pnpm publish:districts` | Rebuilds the district pages. | After a district weekend. |
| `pnpm publish:roster-seasons` | Refreshes events and rosters of a season with no game yet. | While that season has no game. |
| `pnpm ingest` | Pulls TBA into the local corpus. | `pnpm rebaseline` runs it for you. |
| `pnpm live:report <eventKey>` | Shows how fast a live event's results reached the site. | After a live event. |
| `pnpm check:deployed-assets` | Checks the deployed site's files load in a browser. | After every site deploy. |
| `pnpm cleanup:r2-generations` | Lists and deletes old algorithm versions in R2. | Rarely. `pnpm rebaseline` prunes for you. |
| `gh run list` | Shows CI. | After every push. |

## 3. Deploying the Worker

A push to `main` that touches the Worker or the code it shares deploys it from CI
(`.github/workflows/worker.yml`): Worker tests, then D1 migrations, then the deploy. CI steps
aside when the commit changes an algorithm version, because that deploy must be followed by a
republish and a seed. Run `pnpm rebaseline` for those. `npx tsx scripts/workerDeployGate.ts`
prints which case a commit is.

By hand, the steps are the same:

1. Apply D1 migrations first, then check the tables exist. A missing table is not a build
   error. It is a tick that fails or runs unguarded every minute.

   ```bash
   cd apps/worker
   npx wrangler d1 migrations apply sigmascout-state --remote
   npx wrangler d1 execute sigmascout-state --remote \
     --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;"
   ```

   Expect `algorithm_state`, `event_cursor`, `ingest_log`, `event_lease` and `alert_marks`.

2. Deploy from a clean tree: `pnpm worker:deploy` from the repo root.
3. Check it is healthy:
   - The deploy output lists two bindings (`DB`, `ARTIFACTS`), two vars (`TBA_BASE_URL`,
     `LIVE_ALGORITHM_IDS`), the schedule `* * * * *` and the workers.dev URL.
   - `npx wrangler deployments list` shows the new version at 100%.
   - `npx wrangler tail sigmascout-worker --format json` shows a `tick` line with `"ok":true`
     within a minute.

A Worker change is not shipped until step 3 passes. After a CI deploy, check the run is green
and look for the `tick` line. If a deploy changes how district verdicts are computed, deploy
while no district event is between the end of its playoffs and its awards being posted.

## 4. Secrets

The Worker has three secrets. None is ever in `wrangler.toml`, a log line, a commit or a test.

| Name | What it is |
|---|---|
| `TBA_API_KEY` | The TBA read key. Without it every TBA request fails. |
| `TBA_WEBHOOK_SECRET` | The value TBA signs webhooks with. TBA generates it. Without it every webhook answers 503. |
| `ALERT_WEBHOOK_URL` | Where alerts are posted. Optional. Without it alerts are only logged. |

`secret put` asks for the value with hidden input. Paste it there. Never put a value on a command
line, because that lands in shell history.

```bash
cd apps/worker
npx wrangler secret put TBA_API_KEY          # same for the other two names
npx wrangler secret list                     # names only, never values
grep -c '^TBA_WEBHOOK_SECRET=' ../../.env    # is a key in .env? prints a count, not the value
```

To change `TBA_WEBHOOK_SECRET`, change both sides back to back: the Worker secret and the webhook
entry on the TBA account page. Until they match every webhook answers 401, and TBA can delete a
webhook that keeps answering non 200. Afterwards check the webhook is still listed on TBA.

## 5. Rebaseline / republish

A rebaseline replays every season offline and overwrites the live state. It fixes any drift in
the Worker's folding. Skipping one breaks nothing. Run it before and after an event weekend.
The one command is `pnpm rebaseline`. It runs six steps in this order:

1. **ingest**: pulls the year's matches, rankings, alliances, event teams and awards from TBA. The
   year is the current calendar year. Pass `--year 2026` for another.
2. **deploy**: deploys the Worker. This comes before the publish on purpose. A new manifest can
   carry things an older Worker does not understand. A newer Worker on an older seed only stops
   folding until the seed lands.
3. **publish**: runs `pnpm publish:seasons`. It writes every season to R2, then the seed as a
   bundle under `v1/seed/<generation>/`, and the two manifests last. It also writes the seed as
   SQL files to `reports/publish/`, as a fallback.
4. **seed**: waits for the Worker. Every minute the Worker compares the published generation with
   D1 and loads the bundle itself (`apps/worker/src/seedLoader.ts`). It logs `seed-loaded` and
   writes `v1/manifest/seed-status.json`. Folding is off from the manifest upload until that
   load ends, a minute or two. If the step times out after 15 minutes, look for
   `seed-load-failed` in the tail. `pnpm rebaseline --from seed --manual-seed` applies the SQL
   files with wrangler instead; the cursors file goes last because it carries the marker that
   lets the Worker fold again.
5. **verify**: checks the live manifest moved to the new generation.
6. **prune**: deletes the algorithm versions the run replaced.

`--from <step>` resumes at `ingest`, `deploy`, `publish`, `seed`, `verify` or `prune`. A failed
step stops the chain and prints the exact flag. `--skip-ingest`, `--skip-deploy` and
`--skip-prune` drop a step.

**What it refuses.** It will not start a publish when any of these is true:

- a live window is open, or opens within 6 hours. A probe window counts.
- the live windows file cannot be read.
- the tree has uncommitted changes to tracked files.
- HEAD is not on a remote branch.

`packages/harness/publish.ts` makes the same checks on any run that is not `--dry-run`, so
`pnpm publish:seasons` refuses too. `pnpm publish:roster-seasons` is held only to the clean,
pushed tree: it writes nothing the Worker folds into, so it may run during a live event. The
overrides are `--allow-live-event` and `--allow-unpushed`. Use them in an emergency only.

No publish command names its seasons. The lists come from `packages/wire/seasons.ts`.

- **How long.** The first publish after this record was written takes about 3 hours. Later ones
  are much shorter: a season whose matches and versions did not change keeps the simulation
  files already in R2 (`packages/harness/presimReuse.ts`). Each run rebuilds 1 in 40 of them as
  a check and stops if one differs. `--no-presim-reuse` on `publish.ts` builds everything.
  Detach long runs from the terminal.
- **Between the publish and the seed** the Worker logs `state-generation-mismatch` and folds
  nothing. That is expected and lasts minutes. If it goes on after the run, run
  `pnpm rebaseline --from seed`.
- **The prune** refuses versions written in the last hour. That guard has no bypass. Run
  `pnpm rebaseline --from prune` an hour later, or leave it: the next rebaseline prunes first.
  A republish at the same version overwrites in place and leaves nothing to prune.
- **Afterwards** commit `docs/publish-budget.md`. The publish rewrites its budget block.
- **Always seed all four files.** The Worker reads all three algorithms' state. Seeding one file
  after a state shape change leaves the other two unreadable.
- `pnpm rebaseline` does not touch district pages. See section 11.

## 6. Live events

With no operator, this happens:

- Once an hour the Worker asks TBA for the season's events. A new event gets a probe window, a
  stub page and an Events list row. A moved event's window moves.
- Every minute the Worker checks each open probe window with one TBA request. When matches
  appear, the event is promoted and folded like any other.
- Each new result is folded for all three algorithms. The tick then reprices the upcoming
  matches, rewrites the event and team pages, and merges TBA's own rankings and alliances.
- District points are refreshed while a district event is live and for 24 hours after it.
- Cloudflare keeps every tick's log, so nobody has to watch during the event.

The Worker folds only events of the season its D1 state belongs to. Other seasons are refused.

During a live event, never:

- run `pnpm rebaseline`, `pnpm publish:seasons` or any other full republish. A result folded
  during the publish is lost until the next one.
- seed D1 or edit D1 state rows by hand. If state looks wrong, rebaseline after the event.
- run the replay rig.

A republish after the event fills in what the live path leaves out, such as percentile numbers
on live rows and the season final tiers.

## 7. Alerts

After each cron tick the Worker posts to `ALERT_WEBHOOK_URL`, a Discord or Slack style incoming
webhook. The code is `apps/worker/src/alerts.ts`. It alerts when:

- the tick threw.
- any stage logged a `*-failed` line.
- folding has been blocked for 15 minutes: the seed does not match the published generation,
  events are skipped because another tick holds them, or events fail every tick.
- matches folded in the last 6 hours and no TBA webhook arrived. This is checked on the hour.

Each problem alerts at most once an hour. The webhook one alerts at most once in 24 hours.
With the secret unset the alert is still logged as an `alert` line, so `wrangler tail` shows
what would have been sent. A failed post logs `alert-send-error`.

Alerts keep their state in the D1 table `alert_marks` (migration `0005_alert_marks.sql`).
Without the table the pass logs `alert-pass-error` and sends nothing.

## 8. Watching it

```bash
cd apps/worker
npx wrangler tail sigmascout-worker --format json
```

Older logs are in the Cloudflare dashboard: Workers & Pages, `sigmascout-worker`, Observability.

Each cron tick ends with one `tick` line. A webhook tick's line also carries
`"trigger":"webhook"` and `eventKey`. The fields worth reading:

| Field | Meaning |
|---|---|
| `ok` | `false` means the tick threw. Read `error`. |
| `durationMs` | Wall time. Over 60000 means ticks overlap. |
| `eventsConsidered`, `eventsAdvanced` | Live events with news this tick, and those that folded it. |
| `eventsFailed` | Events or probes that failed this tick. They retry next tick. |
| `eventsProbed`, `eventsPromoted` | Probe windows checked, and those that became live events. Probed above zero with promoted at zero is a normal quiet weekend. |
| `eventsSkippedInFlight` | Windows skipped because another tick still held them. |
| `stateGenerationMismatch` | `true` means folding is stopped until D1 is seeded. |
| `districtsConsidered`, `districtsRefreshed`, `districtsUnchanged`, `districtsFailed` | The district pass. |
| `tbaRequests`, `subrequestsUsed` | The tick's size. An idle tick is 0 and 1. |

**The ingest log** is the D1 table `ingest_log`. It records what each tick saw and when: one row
per changed TBA answer, folded match, phase change and swallowed failure. Rows older than 60
days are pruned. Read it with `pnpm live:report <eventKey>`.

**D1 queries.** Run them from `apps/worker` on the logged in wrangler session. Do not add
`--env-file` to a `--command` call: the `.env` token is refused there.

```bash
# What state is loaded, per algorithm and version
npx wrangler d1 execute sigmascout-state --remote --command "SELECT algorithm_id, algorithm_version, COUNT(*) FROM algorithm_state GROUP BY 1, 2;"
# The latest swallowed failures
npx wrangler d1 execute sigmascout-state --remote --command "SELECT event_key, subject, observed_at, detail FROM ingest_log WHERE kind='failure' ORDER BY id DESC LIMIT 20;"
# Leases held right now. Expect none between ticks.
npx wrangler d1 execute sigmascout-state --remote --command "SELECT * FROM event_lease;"
# What the alert pass remembers
npx wrangler d1 execute sigmascout-state --remote --command "SELECT * FROM alert_marks;"
```

To see what the Worker thinks is live, read the live windows file, not the calendar:
`curl -s https://data.sigmascout.org/v1/manifest/live-windows.json`.

## 9. When something is wrong

| Symptom or log line | Meaning | What to do |
|---|---|---|
| `state-generation-mismatch`, or `stateGenerationMismatch: true` | D1 is not seeded from the generation the manifests name. The tick folds and writes nothing. | Normal for minutes during a rebaseline. Otherwise `pnpm rebaseline --from seed`. Never a redeploy. |
| `state-season-mismatch` (or `roster-suspended` with that reason) | An event's season is not the season of the D1 state. That event is refused. Others are fine. | Rebaseline with the event's season as the last game season. Never edit the manifest. |
| `event-failed` | One event's fold failed. Its claim is undone and it retries next tick. | Read `error`. `LeagueRowShapeVersionError` means the Worker and the seed are at different state shapes: finish the pair with `pnpm worker:deploy` or `pnpm rebaseline --from seed`. `FoldLeaseTimeoutError` now and then is harmless. |
| `phase-b-failed` | The state was saved but the page writes failed. The pages lag behind the state. | Read `error`. A later result at the event rewrites the pages. If it repeats, run the failures query in section 8. |
| `events-in-flight` every tick | Another tick still holds the events. A killed tick's lease lasts 15 minutes. | Wait 15 minutes. To clear at once: `npx wrangler d1 execute sigmascout-state --remote --command "DELETE FROM event_lease;"` |
| `tba-webhook-rejected` with `reason: "hmac"` | The Worker secret and TBA's webhook secret differ. | Set the Worker secret to the value TBA shows. Check the webhook is still listed on TBA. |
| `tba-webhook-secret-missing` | `TBA_WEBHOOK_SECRET` is not set. Webhooks answer 503. | `npx wrangler secret put TBA_WEBHOOK_SECRET`. |
| No `tba-webhook-` lines during a live event, or the "no TBA webhook" alert | TBA deleted the webhook, or the yearly subscription lapsed. | Section 14. The cron still updates the site. |
| A tick that throws (`"ok":false`) | The whole tick failed. | Read `error` on the `tick` line. Check the deploy output listed both bindings and `npx wrangler secret list` shows `TBA_API_KEY`. If a deploy caused it, roll back (section 10). |
| `live-tier-defaulted` | `LIVE_ALGORITHM_IDS` did not reach the deployed Worker. | `pnpm worker:deploy` from the tracked config. |
| Ticks arrive but nothing is considered or probed during an event | No window covers now. | Read the live windows file. The hourly calendar adds missing events. A rebaseline after the weekend rebuilds the file. |
| One algorithm stands still while the others move | Its state is missing or at an old shape. | `pnpm rebaseline --from seed`. |
| District points not moving during a district event | The district pass fails or has no page to merge into. | Read the four `districts*` fields. Look for `district-refresh-failed`, `district-artifact-missing` and `district-pass-suspended`. The Worker never creates a district page: publish it (section 11). |
| A result took long to show | TBA, the cron, a skipped tick or a failed page write. | `pnpm live:report <eventKey>`. |
| A D1 seed import fails | `--file` uploads, then imports. The first call can fail after the upload. | Run it again. `pnpm rebaseline` retries once itself. The proof it landed is the state query in section 8, not the exit code. |
| A D1 call is refused for auth | `--file` needs the `.env` token. `--command` needs the logged in session. | Use `--env-file` with `--file` only. `reports/publish/SEED-COMMANDS.txt` has the exact seed lines. |
| The D1 daily write cap | A full seed writes about 66,000 rows. The paid plan allows 50 million a month, so there is no daily cap to hit. | Nothing. Still never seed during a live event: a seed replaces live state. |
| The site looks healthy to `curl` but is blank in a browser | The edge cached the HTML page under an asset URL for requests that carry an `Origin` header. | `pnpm check:deployed-assets`. If it fails: Cloudflare dashboard, Caching, Configuration, Purge Everything. Then run it again. |
| A live page shows old matches until a hard reload | The browser cache time on `data.sigmascout.org` is no longer 60 seconds. | Section 13. |

## 10. Rolling back

From `apps/worker`, `npx wrangler rollback` puts the previous Worker code back. It does not undo:

- **D1 state.** What the newer code folded stays folded. If state is suspect, rebaseline.
- **A D1 migration.**
- **R2 pages.** What was written stays written until the next tick or publish overwrites it.
- **A pruned algorithm version.** Deleted objects are gone until a publish writes them again.

If the older Worker cannot read the current seed, it logs `event-failed` with
`LeagueRowShapeVersionError` and folds nothing. Go forward to the newer Worker again.
To roll back the site, revert the commit on `main` and push.

## 11. District publish

```bash
pnpm ingest --years 2026-2026
pnpm ingest:alliances --years 2026-2026
pnpm ingest:districts --years 2026-2026
pnpm publish:districts
```

The three ingest passes feed the district pages. `pnpm rebaseline` runs neither the districts
ingest nor this publish. The publish protects what the Worker wrote. It checks twice, before
and after its bake:

- **It skips a district the Worker is watching**: one with an event inside its window or in the
  24 hours after it. The other districts still publish and the run exits 0. Run it again later.
  `--allow-live` publishes them anyway. That is right only when the event was cancelled, the
  season was never published, or the corpus is known to be newer.
- **It refuses the whole run if it would take back a live fact**, such as alliances picked,
  playoffs done, awards posted, a recorded award winner or a team's points row. Nothing is
  uploaded. Bring the corpus up to date and run it again. `--allow-regress` overrides. That is
  right only when TBA itself took the fact back.

```bash
# Look before you publish. Uploads nothing.
npx tsx --env-file=.env packages/harness/publishDistricts.ts --dry-run --no-bake --check-live
# Check the bake offline. Needs no credentials. Writes to data/local-publish/bake-verify.
pnpm verify:district-bake
```

### The nightly run

`.github/workflows/nightly.yml` runs `scripts/nightly.ts` at 09:30 UTC. For a season with game
rules it ingests the current year and runs the district publish for that year. For a season
listed for its rosters only it runs `pnpm publish:roster-seasons`. It never runs the full
season publish. A failed night shows as a failed workflow run.

It needs a private R2 bucket that holds the corpus, which git does not. To switch it on:

1. Create a private bucket, for example `sigmascout-corpus`. Do not give it a public domain.
2. Upload the corpus once: gzip `data/corpus.sqlite` and put it at `corpus.sqlite.gz`.
3. In the GitHub repository settings add the secrets `TBA_API_KEY`, `R2_ACCESS_KEY_ID` and
   `R2_SECRET_ACCESS_KEY` (an R2 token that can write the site bucket and the corpus bucket),
   and the variable `CORPUS_BUCKET` with the bucket name. Until the variable is set the job
   does nothing.

The nightly corpus and the one on your machine are separate copies. Before a rebaseline, pull
the nightly one or run the ingest step as usual.

## 12. A new season

A season is "roster only" while its game rules are not registered in the code. The site lists
its events and rosters with last season's ratings. It has no matches and no predictions. The
Worker never folds or probes its events, and the D1 seed stays on the last game season.

`pnpm publish:roster-seasons` refreshes it. It ingests the season, publishes only the roster
pages and reads them back to verify. It writes no manifest and no seed, so it may run during
a live event. It still needs a clean tree at a pushed commit.

When the game comes out, the order matters:

1. Declare the season's score breakdown component map and ranking point rules.
2. Rebaseline with the new season as the last season, before its first event. From the moment
   the rules are registered, the live windows file lists the new season's events, and the Worker
   refuses them until the D1 state belongs to that season.
3. Declare the season's district point model, bracket, playoff pay rule and award slate. Only
   then add the season to `pnpm publish:districts`.
4. Redo the TBA webhook subscription (section 14).

The full checklist is `docs/todo/2027-season-before-the-game.md`.

## 13. Site deploys and the cache

Pushing to `main` deploys the site. Then run `gh run list`, and verify with a real browser or
with an `Origin` header. Plain `curl` can look healthy while every browser gets a blank page.

Run `pnpm check:deployed-assets`. If it fails, the edge cache is poisoned: purge everything in
the Cloudflare dashboard and run it again.

**The 60 second cache.** Every page file on `data.sigmascout.org` is cached for 60 seconds at
the edge and 60 seconds in the browser, so a new result can take two minutes to show. Both come
from one Cache Rule in the Cloudflare dashboard for that host: Edge TTL 60 seconds, Browser TTL
"Respect origin TTL". Check with a GET, never a HEAD:

```bash
curl -s -o /dev/null -D - -H "Origin: https://sigmascout.org" \
  "https://data.sigmascout.org/v1/manifest/algorithms.json" | grep -i "^cache-control\|^cf-cache-status"
```

Expect `max-age=60`. A larger number means the Browser TTL on the rule was lost.

**CORS.** R2 allows only the site's own origins, listed in `infra/r2-cors.json`. Pages preview
deploys are not on the list, so their data fetches fail on purpose. After a change, from
`apps/worker`: `npx wrangler r2 bucket cors set sigmascout-artifacts --file ../../infra/r2-cors.json --force`.

## 14. TBA webhook registration

1. Deploy the Worker. Note the workers.dev hostname it prints.
2. On https://www.thebluealliance.com/account choose "Add Webhook". The URL is
   `https://<hostname>/tba-webhook`. TBA generates the secret and shows it next to the entry.
3. Set that value as the Worker secret `TBA_WEBHOOK_SECRET` (section 4). Do it promptly. TBA can
   delete a webhook that keeps answering non 200.
4. Start `npx wrangler tail sigmascout-worker --format json`. Press "Resend Code" on TBA. Read
   `verificationKey` from the `tba-webhook-verification` line. Enter it under "Verify" on TBA.
5. On the myTBA page, Subscriptions, choose "Subscribe to all events this year". Include match
   score, schedule updated and alliance selection. Use a TBA account with no phone linked.
6. **Redo step 5 every January.** The subscription lasts one season.

During a live event the tail then shows `tba-webhook-accepted`, then a webhook `tick` line.

## 15. Replay rig

`scripts/replayRig.ts` drives one recorded event through the deployed Worker. It measures how
fast a result reaches the page, and whether the Worker's output equals an offline replay. A
second small Worker, `sigmascout-fixture-rig` at `fixture-rig.sigmascout.org`, stands in for
TBA. Deploy that one from `apps/worker` with `npx wrangler deploy --config wrangler.fixture.toml`.

```bash
pnpm replay:rig --event 2026cmptx --mode both --live-trigger cron \
  --worker-url https://sigmascout-worker.jrw4561.workers.dev --fixture-url https://fixture-rig.sigmascout.org
```

**It changes production.** It deletes the event's D1 state and pages, adds a live window for it,
and redeploys the Worker twice: once pointed at the fixture, then back. Never run it near a live
event. Always follow it with `pnpm rebaseline`, which is what restores the event. The rig's own
window blocks that rebaseline until it closes.
