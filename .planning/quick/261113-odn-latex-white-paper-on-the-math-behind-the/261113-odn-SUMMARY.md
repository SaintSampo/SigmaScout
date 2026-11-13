---
quick_id: 261113-odn
status: complete
date: 2026-11-13
---

# Summary

Wrote `docs/whitepaper/sigmascout-locks.tex`, a brief white paper on the SPR
match predictor and the Locks event predictor for a high school reader with
one statistics class.

- Docs only. No code, test or published number changed.
- NOT COMPILED. No LaTeX compiler is installed on this machine, so the file
  has not been built to a PDF. It uses only `geometry`, `amsmath`, `amssymb`,
  `booktabs`, `parskip` and `hyperref`.
- Simplifications made for the audience: the update rule is shown with the
  hard rank weights (the shipped model allocates credit by expected rank), the
  slow and fast parts are described in words, and the award share is shown as
  an approximation.
- Figures quoted: about 76% winner accuracy and Brier about 0.16 on 125,422
  official qualification matches (the `SPR_VERSION` 6.0.0 measurement; later
  versions left `predict()` untouched), and the cutoff, captain, pick and
  bracket figures from the methodology content modules.
