# Busy Saturday load on the live tick

Measured 2027-01-01 on one PC. No network was used. The real `runTick` ran against local
stand-ins for R2, D1 and TBA.

## Command

```
npx tsx scripts/measureBusySaturday.ts
npx tsx scripts/measureBusySaturday.ts --real-throttle --max-minutes 75 --out reports/busy-saturday-2026-03-21-real-throttle.json
```

The full report is `reports/busy-saturday-2026-03-21.json` (not in git). The Worker code was
commit `b6aeeaab` with uncommitted changes in the tree.

## The day

2026-03-21, counted from 05:00 UTC to 05:00 UTC the next day. 38 regular season events played
qualification matches. It is the busiest day of 2026. 1,572 matches were played (1,283
qualification). The run covers 12:07 UTC to 04:02 UTC, one tick per simulated minute, 956 ticks.

## Setup

- A temporary corpus holds 2026 up to 05:00 UTC that day. The publisher wrote it into the local
  R2 and D1 with no upload. District pages were built the same way.
- D1 is an in-memory SQLite with the Worker's own migrations. R2 is a map in memory.
- TBA is a `fetch` stub fed from the corpus. Unchanged answers return 304 with an ETag.
- Ticks run one after another. One warm-up tick runs first and is not counted.

## Shortcuts

1. Only 2026 was replayed, with no earlier seasons. Ratings are not the point here.
2. The morning state comes from the publisher, not from a Worker that folded Friday live.
   Presim sidecars were skipped.
3. Live windows are as a publish on the Monday before would leave them. That makes every event
   of the week a probe window, open from 12 hours before its start date for 4 days. So 40
   windows were open all day, though 38 events played.
4. 62 finished events got a cursor row by hand, as the live Worker would have had.
5. The rest of each qualification schedule is posted from the start. A match appears with its
   score and breakdown at its recorded time. No late breakdowns.
6. All playoff rows appear at once, 20 minutes after the last qualification match.
7. Event rankings are rebuilt from played matches, with simplified tie breaks. Alliances and
   awards come from the corpus. Awards appear 30 minutes after the last match.
8. District rankings are the season final standings and never change during the day.
9. Rosters never change. TBA never fails and never answers slowly.
10. The TBA client's 100 ms wait between requests was skipped in the full run and measured
    apart (see below).

## Numbers

667 of 956 ticks folded at least one match. Numbers are per tick.

| Folding ticks | Median | p90 | Max |
| --- | --- | --- | --- |
| Subrequests (counted by the tick) | 315 | 515 | 742 |
| TBA requests | 123 | 150 | 174 |
| D1 calls | 67 | 88 | 113 |
| R2 gets | 69 | 153 | 268 |
| R2 puts | 61 | 137 | 251 |
| Megabytes put to R2 | 4.8 | 7.2 | 9.8 |
| Matches folded | 2 | 4 | 7 |
| Local compute, ms | 184 | 259 | 370 |

- A tick that folds nothing still makes 143 subrequests, 99 of them to TBA.
- 76 ticks used more than 500 subrequests. None used more than 1,000.
- The busiest tick (16:14 UTC): 742 subrequests, 136 to TBA, 87 D1 calls, 268 R2 gets, 251 R2
  puts (204 team pages), 9.4 MB. It folded 3 matches and priced 2 new playoff schedules.
- Whole day: 270,566 subrequests. 110,108 went to TBA, and 104,578 of those came back 304.
- Whole day R2 puts: 48,104. Team pages 29,697, event pages 8,679, lists 4,014.
- Whole day R2 bytes: 3.4 GB. The teams list is 1.6 GB of that (2,001 puts, about 0.8 MB each).
- All 1,572 matches were folded and published. Worst lag was 0.98 simulated minutes.
- Failures: 0. No failed events, no failed districts, no warn or error lines, no tick threw.
- The warm-up tick made 9,136 subrequests and 4,227 R2 puts. It priced 38 schedules at once.

## The TBA wait, measured

The TBA client waits 100 ms between requests, one at a time, whatever the concurrency. With
that wait left on, 75 ticks ran locally. A tick that folded nothing took 10.8 s. The slowest
took 12.5 s. That is about 109 ms per TBA request, with TBA answering at once.

## Cloudflare time, estimated

These are estimates, not measurements. The local stand-ins answer at once. Real calls do not.

- Low: local compute + subrequests x latency / 6. Six is the tick's event concurrency.
- High: local compute + TBA requests x the larger of 100 ms and the latency + every other
  subrequest x latency, one after another.
- TBA floor: TBA requests x 100 ms. The tick cannot be faster than this.

| | Median folding tick | Busiest tick |
| --- | --- | --- |
| Subrequests (TBA) | 315 (115) | 742 (136) |
| TBA floor | 11.5 s | 13.6 s |
| Low, 50 ms each | 2.8 s | 6.5 s |
| Low, 150 ms each | 8.1 s | 18.9 s |
| High, 50 ms each | 21.7 s | 44.2 s |
| High, 150 ms each | 47.5 s | 111.6 s |

The low rows ignore the TBA wait, so the floor replaces them. The real time should sit between
the floor and the high row.

## What this says

- Subrequests stay under 1,000 per tick all day, with the worst at 742. This assumes the
  Workers Paid limit is 1,000 per invocation. Check the current limit before relying on it.
- The first tick after a publish is different. It used 9,136 subrequests. If the limit is
  1,000, that tick cannot finish in one go. This needs a look.
- A normal tick should finish inside one minute. The median sits between 12 and 47 seconds.
- The busiest ticks may not. At 150 ms per call and no overlap, the worst tick is near two
  minutes. The next tick would then start while it runs.
- TBA polling sets the pace. It is 41% of all subrequests, and 95% of those answers are 304.
  Each open window costs a matches poll and a roster poll every minute, played or not.
- Team pages are most of the R2 writes. The teams list is most of the R2 bytes.

## Not measured

Overlapping ticks and the event lease (ticks never overlapped here). Real latency, Worker CPU
time and memory. Webhook ticks, the hourly calendar refresh and the alert pass. TBA errors, slow
answers and late score breakdowns.
