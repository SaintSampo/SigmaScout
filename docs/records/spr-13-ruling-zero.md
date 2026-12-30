# SPR 13.0.0: a red carded alliance with points on its sheet is not folded

Measured 2026-12-30. Walk forward over 2016 to 2020 and 2022 to 2026, offseason events replayed,
official matches scored (150,737 decided matches).

## The defect

A whole alliance disqualified to 0 is a ruling, not robots scoring zero. The field system
normally records it as a negative `adjustPoints`, and SPR already removes the adjust from its
target, so those matches fold the robots' real points. Some offseason sheets carry no
`adjustPoints`. There the total is 0 while the scoring fields still hold what the robots scored,
and SPR folded the 0. Found at `2026cacc_sf8m1` (573 points on the sheet, total 0).

## What was tried

| Variant | Right picks | Brier |
| --- | --- | --- |
| SPR 12.0.0 | 114,862 | 0.158671 |
| Skip every whole alliance disqualification with no negative adjust | 114,857 | 0.158675 |
| Skip it only when the sheet still shows points (shipped) | 114,862 | 0.158671 |

The wide variant was worse and was dropped. The shipped variant changes no scored prediction:
the only matches it touches are at offseason events in 2018 and 2026, which are not scored.

## What moves

Final 2026 ratings: frc701 21.6 to 42.4, frc3045 168.7 to 175.4, frc841 191.4 to 193.2,
frc6814 42.5 to 34.0. In 2018 four teams move by more than one point, the largest by 3.3. No
other season moves.

## Decision

Accuracy and Brier are unchanged, not improved. Jacob chose to ship it anyway on 2026-12-30 as a
data fix: the ratings it corrects were wrong for a known reason.
