# Locks tie break, 2027-01-02

Teams level on points at a cutoff used to stay open for good. They are now split by FIRST's
tiebreakers when neither team can earn more points.

## The rule

FIRST sorts teams level on season points by nine criteria (game manual, "District team sort
criteria"). The first five need only the per event points:

1. Total playoff points
2. Best playoff finish at one event
3. Total alliance selection points
4. Best alliance selection at one event
5. Total qualification points

Criteria six to eight are a team's three highest match scores. The ninth is a random draw. The
district files do not carry match scores, so a pair the first five leave level stays open.

The tie break is worked out from the points, not read from TBA's rank. TBA's rank describes
the end of the season. The district tier and a rewound page need the order at an earlier point.

## When it is used

Only between two teams whose points are final. A team that can still earn points is treated
as before: a tie with it counts against both sides.

At the district tier the tie break can prove Locked but never Out. The team that loses the tie
is next in line when a team ahead declines, and 40 of 73 such teams did play their district
championship. The Championship tier also reads a district tier Out as "cannot play the
district championship", so calling that team Out would weaken Championship locks. The corpus
walks caught this on the first attempt.

## Checks

| Check | Result |
| --- | --- |
| Tied neighbours in TBA's district rankings, 2016 to 2026, that the five criteria decide | 5,072 |
| Of those, TBA's order agrees | 5,072 |
| Tied neighbours the five criteria leave level | 1,898 |
| Random districts against the plain pairwise definition (`locks.test.ts`) | 300 of 300 |
| FIRST's own ranking page, tied pairs read | 2 of 2 agree (2023 PNW 2147 over 360, 2018 Indiana 1720 over 234) |

FIRST's pages for six other pairs did not load. For 2022 Ontario, FIRST lists 4039 on 232
points and TBA lists 227. That is a difference in the points TBA holds, not in the tie break.

## Effect on past seasons

Stored verdicts recomputed over 109 district seasons, 2016 to 2026.

| Tier | Open to Locked | Open to Out |
| --- | --- | --- |
| District championship | 84 | 0, by design |
| Championship | 20 | 16 |

Attendance at the next event, 2020 left out:

| Group | Went |
| --- | --- |
| Already Locked on points, district championship | 5,324 of 5,523 |
| Newly Locked, district championship | 68 of 79 |
| Newly Locked, Championship | 11 of 13 |
| Newly Out, Championship | 6 of 11 |

A newly Locked team that stayed home declined its place. 2023 PNW shows it: FIRST ranked 2147
above 360, and 360 went. A newly Out team is first in line when a team ahead declines, which
is why about half of them went. Out means out on points, never "cannot get in".

## Limits

- Attendance cannot prove the order for the district tier. FIRST's page shows only the final
  ranking, after the district championship.
- Locks has no version number of its own. The stored verdicts change at the next district
  publish. The site works the verdicts out in the browser, so it changes on deploy.
