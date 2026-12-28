# Nova: a research model that beats SPR

"Nova" is a working name. The model lives in this folder only. Nothing is
published, registered or wired into the site or the Worker.

## What it is

SPR with three new ideas and one fix. With all four off it is SPR exactly
(`parity.ts`, and a unit test in `model.test.ts`). Every SPR parameter is kept
at its frozen value. There are two new knobs.

1. **Solo evidence.** TBA says what each single robot did in a match: climbed,
   parked, left the start line. Every other public model sees only the alliance
   score and has to guess how to split it three ways. Here each robot's own
   points are a direct reading of that one robot. How strongly solo points rise
   with overall rating, how much teams differ, and how noisy one match is are
   all measured from the season while it is played. Knob: `indTrust` = 4.
2. **Linked ratings.** Inside an event the model tracks how teams' ratings
   depend on each other. If two partners scored well together and one later
   proves weak, the other gets the credit. OPR does this but has no memory.
   EPA and SPR have memory but not this. No knob.
3. **Picks.** Alliance selection is a ranking made by people with scouting data
   no public model has. Before playoffs, each picked team is pulled toward the
   rating the model holds at that pick's place in the order. Knob: `pickGain`
   = 0.4.
4. **Season scale.** The point scale is a running mean that restarts each
   season, not SPR's 100 match trailing average. This was already an open lead
   from the SPR adaptation test. No knob.

## Results

Design used 2016 to 2022 only. The settings were frozen, then 2023 to 2026 was
scored once. Same matches and same scorer for both models. Ranges are 95%,
bootstrapped by event.

| Seasons | Matches | SPR | Nova | Accuracy change | Brier change |
|---|---|---|---|---|---|
| 2016 to 2022 (design) | 82,592 | 72.93% / 0.1751 | 73.87% / 0.1705 | +0.94 | -0.0046 |
| 2023 to 2026 (test) | 69,251 | 78.08% / 0.1484 | 78.89% / 0.1437 | +0.81 (0.63 to 0.99) | -0.0047 (-0.0051 to -0.0042) |
| 2023 | 16,253 | 76.52% / 0.1565 | 77.65% / 0.1503 | +1.13 | -0.0061 |
| 2024 | 16,906 | 76.86% / 0.1565 | 77.58% / 0.1516 | +0.72 | -0.0048 |
| 2025 | 17,785 | 78.59% / 0.1452 | 78.98% / 0.1413 | +0.39 | -0.0039 |
| 2026 | 18,307 | 80.07% / 0.1368 | 81.10% / 0.1328 | +1.03 | -0.0040 |

On the test seasons: qualification matches +0.93 points, playoffs +0.24 points
(the playoff accuracy range includes zero; playoff Brier is clearly better).

The production modules on the same 69,251 test matches (`fourWay.ts`):
OPR 67.47% / 0.1910, EPA 77.58% / 0.1582, SPR 78.09% / 0.1483.

What each part is worth on the test seasons, by leaving it out of the full
model (`attribution.ts`, run after the test, changes nothing):

| Left out | Accuracy lost | Brier lost |
|---|---|---|
| Season scale | 0.26 | 0.0009 |
| Solo evidence | 0.24 | 0.0019 |
| Picks | 0.10 | 0.0006 |
| Linked ratings | 0.09 | 0.0006 |

Solo evidence depends on the game. It is worth most when robots score a lot
alone (2023: 37% of points) and nothing in 2026 (1% of points).

## Tried on 2016 to 2022 and dropped

- A season wide "spread" factor shared by all teams: much worse in 2017.
- Extra uncertainty for days away between events: worse.
- A separate confidence setting for playoffs: no change.
- Carrying late season form into the next season: worse.
- A scale that follows the league improving inside a season: worse than the
  plain season mean.
- Using a robot's solo result to explain the rest of the alliance's score in
  the same match: the two are barely related (correlation under 0.1).
- Keeping the slow and fast covariance inside one team: no gain.
- Scoring robot actions by learned value, not game points (`learned`): works
  with no point values at all (+0.80 on design in the full model) but a little
  behind game points (+0.94). Kept in the code, off. It could cover the first
  days of a new game before the point values are written down.
- Retuning any SPR parameter inside the new structure: none of 16 changes
  helped on both measures.

## What shipping it would take

- A production module in `packages/core/algorithms`, checked against this one.
- State: one covariance block per event, (teams x 3) squared numbers. A 60 team
  event is about 130 KB. The Worker state shape changes.
- Alliance picks must reach the fold before an event's first playoff match.
- One small function per season mapping per-robot fields to points
  (`robotPoints` in `data.ts`). 2027 needs one when the game is known.
- Displayed uncertainty (X ± Y) has not been calibrated for this model.
- It has no ranking point model, so it cannot drive the rank simulation.

## Limits

- 2023 to 2026 is now spent for this model. A later change needs 2027.
- Picks wait for the event's last scheduled qualification match. 19 events have
  timestamps that put a playoff match earlier; without that wait, picks would
  reach 316 qualification predictions early.
- SPR here is the research copy at its frozen parameters. The production module
  scores within 0.03 points of it on every test season.

## Commands

    npx tsx packages/nova/parity.ts       # all off equals SPR, design seasons
    npx tsx packages/nova/holdout.ts      # the 2023 to 2026 test
    npx tsx packages/nova/attribution.ts  # leave one out
    npx tsx packages/nova/fourWay.ts      # production OPR, EPA, SPR (about 12 minutes)
    npx tsx packages/nova/checkFields.ts  # per-robot point values and mapping

The parsed match stream is cached at `data/nova-matches.cache.json`. Delete it
after an ingest.

## Name

Jacob named this model SPR 12.0 on 2026-12-28. "Nova" is only the folder name.

## Placebo checks (2026-12-28)

`npx tsx packages/nova/placebo.ts`, test seasons, gain over SPR in accuracy points / Brier x 10,000:

| Run | Gain |
|---|---|
| Model as frozen | +0.81 / -46.8 |
| Solo evidence off | +0.58 / -28.0 |
| Each robot's points given to the wrong robot | +0.31 / -16.4 |
| Picks off | +0.71 / -41.2 |
| Pick order scrambled | +0.64 / -40.4 |

Wrong information does worse than no information both times, so the gain
comes from the information being right.

## The ± (Sigma) study (2026-12-28)

Question: can the ± be made into a true measure of one robot's own steadiness?

Finding: mostly no, and no formula fixes it. Deal each team's matches in a
season into two piles and compare how far its alliances missed in each
(`sigmaSignal.ts`). If steadiness showed in alliance scores the piles would
agree. They barely do: 0.09 on a 0 to 1 scale across 2016 to 2022, and 0.02
when only bad misses are counted. A robot's own published points are
different: the same two pile check gives 0.5 to 0.98.

Tried (`sigma.ts`, `sigmaStudy.ts`, `sigmaSim.ts`):

- Handing each robot its likely share of a miss in place of an even third.
  In a made up season with known answers it ranks robots far better (0.61
  against 0.22). On real matches it is no better than the live ±.
- Longer memory, more or less shrinkage, carrying across seasons. No setting
  lifts the "does the ± predict that team's next event" score above about
  0.07. The live ± scores 0.05 to 0.06.
- Reading each robot's own points directly. This is the one real gain: the ±
  then tracks the robot's own swing about three times better (0.18 against
  0.06 on 2023 to 2026, 0.26 against 0.02 on 2016 to 2022).

Side effect to know: every candidate that is less noisy than the live ± is
also more tightly tied to the rating, because the differences the live ±
shows between equally strong teams are mostly noise.

### Chosen for SPR 12.0 (Jacob, 2026-12-28): add own points to the live ±

`LiveSoloSigma` in `sigmaStudy.ts`. The live formula is untouched. Where a
robot's own points are published, their miss is measured on that robot alone
with a second copy of the same accumulator, started fresh each season. Only
the rest of the alliance's miss is split three ways. The ± is the two parts
combined; the match band multiplies only the shared part by three.

Picked on 2016 to 2022 (fresh each season beat carrying it), then run once on
2023 to 2026:

| | Live ± | With own points |
|---|---|---|
| Tracks the robot's own swing (design) | 0.018 | 0.116 |
| Tracks the robot's own swing (test) | 0.061 | 0.171 |
| Predicts the team's next event (test) | 0.061 | 0.063 |
| Says which matches will be wild (test) | 0.006 | 0.008 |
| Scores inside one band (test, 68% is right) | 70.1% | 68.0% |

So it is about three times better at the part that can be seen and the same
everywhere else. The test seasons were looked at more than once during this
study, for other candidates, so treat the test column as a check, not proof.
It does not fix the two things Jacob named: the ± still grows with rating,
and most of the difference between equally strong teams is still noise.

## Probe: per-robot fuel read from video (2026)

FRC Vision Scout (frcscout.app) published the fuel each robot scored in 4,446
matches at 49 events in 2026, read from broadcast video. `vision.ts` adds that
count to each robot's solo points. Scored on the 4,621 matches at those events.

| Arm | Accuracy vs SPR | Brier vs SPR |
|---|---|---|
| Nova, tower points only (trust picked the same way) | +1.71 | -0.0066 |
| Nova, tower plus video fuel, `indTrust` as frozen (4) | +0.72 | -0.0041 |
| Nova, tower plus video fuel, `indTrust` 0.5 | +2.28 | -0.0125 |
| Video fuel handed to the wrong robot | -2.69 | +0.0129 |

Video against tower only, same matches, 95% range by event: accuracy +0.56
points (-0.40 to +1.55), Brier -0.0059 (-0.0081 to -0.0036).

- Brier is clearly better. Accuracy is better but the range includes zero.
- The frozen trust knob does not fit video fuel: it was set for small slices
  such as climbs and fuel is nearly the whole score. The 0.5 was picked on half
  the events and scored on the other half; both halves picked 0.5.
- This is a probe, not a test. 2026 was already spent, coverage is 49 events
  that lean late in the season, and the counts were made in December, not live.

    npx tsx packages/nova/vision.ts   # about 10 minutes; data fetch is in the file header

## What shipped as SPR 12.0 (decided 2026-12-28)

Three of the four ideas: season scale, solo evidence and picks. Linked
ratings was left out. It changes every team at an event after each match,
and the Worker, the rewind files and the browser pricer all store one row per
team that moves only when the team plays. It is also the smallest of the four.

`npx tsx packages/nova/shipped.ts`, against SPR on the same matches:

| Seasons | SPR | SPR 12.0 as shipped | Accuracy | Brier |
|---|---|---|---|---|
| 2016 to 2022 | 72.93% / 0.1751 | 73.74% / 0.1711 | +0.81 | -0.0040 |
| 2023 to 2026 | 78.08% / 0.1484 | 78.79% / 0.1443 | +0.71 | -0.0041 |

Every season is better on both, design and test. This subset was not picked
by looking at the test seasons: it is the frozen model with one idea removed
for engineering reasons, and its test number already existed from the
leave one out run.

The production module is `packages/core/algorithms/spr.ts`.
`npx tsx packages/nova/productionParity.ts` replays it the way the publisher
does and compares it with the research model: the first season agrees to 15
decimal places, and on 2023 to 2026 production scores 78.80% / 0.1443. The
small per match gaps in later seasons come from how production has always
carried teams across seasons (every boundary, from the last official match),
which this port did not change.

One production choice the research code did not need: a pick's move waits in
`pendingPicks` until the picked team next plays, so a team's row still only
changes when that team plays. `predict` counts the move from the moment the
picks are known, so the numbers are the same.

Still to come, each as its own version: the ± with own points, then linked
ratings (which should prove itself on 2027 matches first).
