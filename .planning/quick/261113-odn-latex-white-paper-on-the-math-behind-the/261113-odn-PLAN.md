---
quick_id: 261113-odn
description: LaTeX white paper on the math behind the Locks predictor and the SPR match predictor
date: 2026-11-13
---

# Plan

One task, docs only, no code changes.

1. Write `docs/whitepaper/sigmascout-locks.tex`: a brief white paper for a high
   school student with one statistics class. Two parts: the SPR match predictor
   (rating, uncertainty, rank weights, win probability, the update rule, Brier)
   and the Locks event predictor (district point rules, the 1,000 run
   simulation, how the runs are read, Locked as a guarantee, measured results,
   limits).

Sources, all read from the working tree: `packages/core/algorithms/spr.ts`,
`packages/core/districts/qualPoints.ts`,
`packages/core/algorithms/simulation/allianceWinProbability.ts`,
`rankSimulation.ts`, and the methodology content modules
(`sprContent.ts`, `districtLedgerContent.ts`, `alliancePicksContent.ts`,
`awardsContent.ts`). Every figure in the paper is one of theirs.

Planned and executed inline, with no planner or executor agent.
