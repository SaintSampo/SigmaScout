/**
 * BPR - Bayesian Power Rating.
 *
 * A per-team latent scoring contribution tracked by a Gaussian filter in
 * SCALE-FREE units: a rating of 1.0 is a league-average team, measured in
 * multiples of (average alliance output / 3). The point scale is estimated
 * online and cancels out of the win probability, which is what lets one
 * parameter set apply to a season whose scoring level was never observed
 * when the parameters were chosen.
 *
 * `scale` is the running mean alliance output of the season so far. It
 * restarts at every season boundary (`carrySeason`), so a new game's scoring
 * level comes from its own first matches. Early in a season it still moves
 * quickly, and `r` is fit against the same reference `teamMetrics` multiplies
 * back in, so only `r * unit` is comparable between teams: the scale-free
 * rating on its own must never be ranked, tiered or published.
 *
 * WHAT 12.0.0 READS BEYOND THE ALLIANCE SCORE. Two things no other public
 * model uses. Each robot's own points (`soloPoints.ts`: climbs, start line
 * crossings) are a reading of that one robot, so the three way split of an
 * alliance score is a guess about less of it (`foldTotal`). And the order
 * teams are picked in at alliance selection moves the picked teams
 * (`pickMoves`). These and the season scale were chosen on 2016-2022 in
 * `packages/nova/` and then scored once on 2023-2026 against 11.0.0: 78.79%
 * winner accuracy against 78.08%, Brier 0.1443 against 0.1484, better in all
 * four seasons on both (`packages/nova/RESULT.md`). Every 11.0.0 parameter is
 * untouched. 2023-2026 is spent as a test for this model.
 *
 * PROVENANCE. Structure and hyperparameters were selected using ONLY seasons
 * 2016-2022, then evaluated on 2023-2026 on 2026-09-08: 78.05% winner
 * accuracy over 69,511 matches (78.37% over qualification matches alone). The
 * research harness, the pre-committed selection rule and that 2023-2026 run
 * live in `packages/spr/` and
 * `.planning/quick/260908-b4t-fresh-2023-blind-model/`. 2023-2026 was released
 * for use on 2026-09-14 (quick task 260914-ndu).
 *
 * QUICK TASK 260910-4bf (2026-09-10) changed the scoring target AFTER that
 * evaluation ran: the target now also subtracts TBA's `adjustPoints` — a
 * manual scorekeeper correction — alongside `foulPoints` (see
 * `correctionsOf` below). The 78.05% figure above therefore describes the
 * revision of this file that predates this change, not this one. Measured
 * deltas were +0.087pp accuracy / -0.00036 Brier on 2023 (design-adjacent)
 * and +0.003pp / -0.00009 on the 2024-25 slice — BOTH accuracy
 * intervals spanned zero. The change is justified by attribution — a
 * scorekeeper correction is not robot performance — not by measured
 * accuracy.
 *
 * Four components earned their place on design-year evidence, each beating a
 * two-standard-error bar (0.31pp on 82,946 matches):
 *
 *   season carryover        +1.80pp
 *   two-timescale state     +1.05pp
 *   anti-additivity         +0.53pp
 *   foul-adjusted signal    +0.30pp
 *   online link calibration  0.00pp accuracy, log loss 0.557 -> 0.529
 *
 * Five further ideas were tried and REJECTED as inside noise, and are
 * deliberately absent here rather than present-but-disabled: a per-team
 * foul-conceded submodel, elimination down-weighting, defensive suppression,
 * Huber robustness, and a learned red-side bias. `packages/bpr/model.ts`
 * retains them behind inert defaults for future research.
 *
 * Like `opr.ts` and `epa.ts`, and unlike `vpr`, BPR carries no ranking-point
 * model, so it emits no `redRpPmf`/`blueRpPmf` and cannot drive the rank
 * simulation. That is a deliberate scope boundary, not an omission.
 *
 * DISPLAYED UNCERTAINTY IS CALIBRATED SEPARATELY from the filter's internal
 * variance, because the two are not the same number — see `displaySdFactor`.
 * The filter's own variance is ~2x its realized variance, which `tau` hides in
 * the win probability but which used to ship straight to the screen.
 */
import { TOTAL_METRIC_KEY, type AlgorithmModule, type MatchResult, type Prediction, type SeasonBoundary, type TeamMetric, type TeamMetrics, type UpcomingMatch } from "./types.js";
import { foldsIntoRatings } from "./eventTypes.js";
import {
  COMPONENT_GROUP_IDS,
  COMPONENT_GROUP_METRIC_KEYS,
  componentsInGroup,
  tryParseBreakdownPair,
  type ComponentGroupId,
} from "./breakdown/index.js";
import { isFullyDemoAlliance, remapDemoTeams } from "./demoTeams.js";
import { soloPoints } from "./soloPoints.js";

export interface SprParams {
  /** Observation noise sd on alliance output, normalized units. */
  readonly obsSd: number;
  /** Process noise (variance) added to the slow component per match played. */
  readonly qSlow: number;
  /** Mean-reversion factor for the fast component, per match played. */
  readonly rhoFast: number;
  /** Process noise (variance) for the fast component per match played. */
  readonly qFast: number;
  /** Prior variance for a team never seen before. */
  readonly priorVar: number;
  /** Prior variance of the fast component. */
  readonly fastPriorVar: number;
  /** Prior mean rating for a never-seen team (1.0 = league average). */
  readonly rookieMean: number;
  /** Variance added to the slow component at a season boundary. */
  readonly seasonVar: number;
  /** Initial link temperature. */
  readonly tau0: number;
  /** Online learning rate for log-tau. */
  readonly tauLr: number;
  /** Adaptation floor for the online season-scale estimate. */
  readonly scaleMinLr: number;
  /** Anti-additivity weights for the 2nd and 3rd strongest team in an alliance. */
  readonly w2: number;
  readonly w3: number;
  /**
   * Allocate an alliance's surprise by EXPECTED rank rather than by sorted
   * point estimate. Mirrors `packages/bpr/model.ts`'s `softCredit` exactly —
   * see that file for the measurement and the reasoning. `false` reproduces
   * the sorted-rank assignment, so the knob is inert at its default.
   */
  readonly softCredit: boolean;
  /**
   * How much noisier than measured one robot's own points are treated as
   * being. Above 1 because a climb or a start line crossing is a coarse
   * reading of a whole robot.
   */
  readonly soloTrust: number;
  /** Own point readings seen in a season before they are used. */
  readonly soloWarmup: number;
  /** Share of the gap to its pick slot's rating that a fully uncertain picked team moves. */
  readonly pickGain: number;
}

/**
 * DISPLAY-TIME variance calibration.
 *
 * The filter does not believe its own variance. Quick task 260910-25c formed
 * the standardized innovation `z = (observed - mu) / sqrt(pv + obsSd^2)` over
 * the design era (166,188 alliance-observations) and measured `sd(z) = 0.7062`
 * against an honest 1.0, with the learned link temperature converging to
 * 0.45-0.63 in every season and never near 1.0.
 *
 * The cause is that `obsSd` does two contradictory jobs: it sets the Kalman
 * gain (`k = w*p / (pv + obsSd^2)`) AND the stated uncertainty. It was selected
 * for winner accuracy, i.e. for the gain, and the online `tau` then repairs the
 * consequence in `pRedWin`. Nothing repaired it in the variance this module
 * EMITS — which is published (`pageArtifacts.ts`) and rendered directly as the
 * displayed `X +/- Y` (`EventMatchTable.tsx`). The interval shipped ~1.42x too
 * wide, and wrongly so by a strength-dependent amount (2022 quintiles ran
 * sd(z) 0.551 -> 1.001, i.e. 1.8x too wide for weak alliances).
 *
 * The benign explanation was tested and FAILED: `corr(z_red, z_blue) = 0.011`,
 * so the independence assumption is fine and only the level is wrong.
 *
 * Fitted by weighted least squares over design-era deciles
 * (`.planning/quick/260910-2pt-.../fit-output.txt`):
 *
 *   sd(z) = 0.7058 + 0.0844 * (mu - 3)
 *
 * Applying it lands overall sd(z) at 1.0001 and tightens the strength quintiles
 * from 0.551-1.001 to 0.961-1.022.
 *
 * WHY THIS DOES NOT MOVE WINNER ACCURACY. The factor is applied ONLY to the
 * emitted variance fields. It never enters `z`, never enters `pRedWin`, and
 * never enters a Kalman gain, so every winner call and every probability this
 * module produces is bit-identical to the frozen model's. The 78.05% figure is
 * a statement about winner accuracy and is untouched. `bpr.test.ts` pins that
 * invariance directly.
 *
 * DESIGN-ERA ONLY. The fit reads 2016-2022 only.
 */
const DISPLAY_SD_A = 0.7058;
const DISPLAY_SD_B = 0.0844;
/**
 * Safety rails for alliance strengths outside the fitted range. Neither binds
 * anywhere in 2016-2022 (observed mu spans 0.283 to 8.099, giving c in
 * 0.477..1.136); they exist so a future season with an extreme rating cannot
 * produce a non-positive or absurd interval.
 */
const DISPLAY_SD_MIN = 0.4;
const DISPLAY_SD_MAX = 1.3;

/** Calibration multiplier on the DISPLAYED standard deviation at strength `mu`. */
function displaySdFactor(mu: number): number {
  return Math.min(DISPLAY_SD_MAX, Math.max(DISPLAY_SD_MIN, DISPLAY_SD_A + DISPLAY_SD_B * (mu - 3)));
}

/**
 * Frozen 2026-09-08. Chosen on 2016-2022 alone by the pre-committed rule in
 * `.planning/quick/260908-b4t-fresh-2023-blind-model/DECISION.md`. Design-era
 * accuracy 73.081%; 2023-2026 accuracy 78.05% (measured 2026-09-08).
 */
export const SPR_PARAMS: SprParams = {
  obsSd: 1,
  qSlow: 0.00002,
  rhoFast: 0.9,
  qFast: 0.015,
  priorVar: 0.1,
  fastPriorVar: 0.25,
  rookieMean: 0.55,
  seasonVar: 0.03,
  tau0: 1,
  tauLr: 0.005,
  scaleMinLr: 0.01,
  w2: 0.7,
  w3: 0.5,
  softCredit: true,
  soloTrust: 4,
  soloWarmup: 300,
  pickGain: 0.4,
};

/**
 * D-13 requires a `{codeVersion}+{paramSetName}` shape, because the paramSetName
 * half becomes part of every published artifact key. `baseline` is the same
 * suffix `opr` (4.0.0+baseline) and `epa` (5.0.0+baseline) carry, and it is the
 * honest one here: BPR has no tuned parameter file and was never touched by
 * the retired Sigma1 core's promoted-version override (deleted by quick task
 * 260913-it4). Its constants were frozen once, on 2016-2022
 * evidence, and are not re-tuned per season.
 *
 * Bumped 1.0.0 -> 2.0.0 (quick task 260910-2pt): `predict()`'s observable output
 * changed. `variance`, `redScoreVarianceOwn` and `blueScoreVarianceOwn` are now
 * multiplied by `displaySdFactor(mu)^2`, so every interval this module has ever
 * published moves (~1.42x narrower overall, more at low alliance strength).
 * MAJOR under D-13's rule that no artifact key may stand for two structurally
 * different outputs.
 *
 * Bumped 2.0.0 -> 3.0.0: `pRedWin` and `winner` now change too, for two
 * independent reasons landed back to back.
 *
 *  1. The scoring target dropped TBA's `adjustPoints` (commit 7c88e234). That
 *     commit altered every prediction this module makes but left the version at
 *     2.0.0, which under D-13 would leave one artifact key standing for two
 *     structurally different outputs. This bump covers it.
 *  2. `softCredit` allocates an alliance's surprise by EXPECTED rank instead of
 *     sorted point estimate, so ratings — and therefore predictions — move.
 *
 * The 78.05% 2023-2026 accuracy no longer describes this module. It
 * describes the revision that predates both changes. Neither change is an
 * accuracy claim: the adjust drop measured +0.003pp on 2024-25 with the
 * interval spanning zero, and softCredit measured +0.014pp likewise. Both are
 * correctness arguments, not performance ones.
 *
 * The paramSetName stays `baseline`: no promoted-version override ever
 * touched BPR, and `softCredit` is a structural correction rather than a tuned
 * value.
 *
 * Bumped 3.0.0 -> 4.0.0 (2026-09-13, todo stray-team-scope-keys-in-live-d1):
 * the Off-Season Demo Team exclusion OPR and EPA have carried since 2026-08-29,
 * which this module predated. A fully-demo alliance skips the match, and every
 * demo or placeholder slot reads and trains one shared pseudo entity (see
 * `update`). It moves `pRedWin` on nearly every official match from 2018 on,
 * through the shared scale and link temperature, and flips 88 official picks.
 * Walk-forward A/B on the publish path (10 seasons, offseason included, the
 * published scorer): pooled accuracy 0.753673 -> 0.753793 (+0.012pp) and
 * pooled Brier 0.163091 -> 0.163076, both strict improvements, so Rule A
 * passes. Per season it is mixed and tiny (2023 accuracy -0.043pp; 2019, 2025
 * and 2026 Brier up by at most 0.00003). Like the two changes above, this is a
 * correctness argument, not a performance claim.
 *
 * Bumped 4.0.0 -> 5.0.0+baseline (quick task 260917-jzh): the published Sigma
 * rarity tier is now the within-window detrended mid-rank of Sigma on the
 * last-official-match Total axis, replacing the difference against a
 * rating-neighbour median (`packages/harness/sigmaMetric.ts`'s file header
 * carries the scheme). MAJOR because every SPR teams and team-season
 * artifact's Sigma tier moves, and D-13's rule holds again: one artifact key
 * may not stand for two structurally different outputs. Measured reason:
 * published Legendary ran 1.9 percent in the bottom decile against 11.4
 * percent in decile 7, and the top decile published 76.5 percent Common
 * against a 50 percent target. `predict()`, `pRedWin`, `variance` and the
 * match band are all untouched -- this is a published-display correction,
 * not an accuracy claim.
 *
 * Bumped 5.0.0 -> 6.0.0+baseline (quick task 260919-368): a preseason Week 0
 * match (TBA event type 100) is predicted and never folded
 * (`foldsIntoRatings`). Until then every season's 11 to 52 Week 0 matches
 * stepped the ratings, the league scale and the link temperature that official
 * week 1 was predicted from. MAJOR because official predictions move.
 * Measured with the published scorer on the identical 125,422 official
 * qualification matches of 2016-2020 and 2022-2026: pooled winner accuracy
 * 0.75580 to 0.75631 and Brier 0.16176 to 0.16144, accuracy better in 7
 * seasons and worse in 3 (2016, 2017, 2022), Brier better in 9 and worse in
 * 1 (2016). Accepted by Jacob 2026-09-19 as a correctness rule, not a tune.
 *
 * Bumped 6.0.0 -> 7.0.0+baseline (quick task 260920-qgg): TBA omits
 * `adjustPoints` entirely at many offseason events, which used to fail every
 * season's `SideBreakdownSchema` and degrade the whole breakdown to
 * `kind: "malformed"`. It now defaults to 0 on absence only (still fails
 * loudly if present as null/a string/non-finite) — see
 * `packages/core/algorithms/breakdown/constants.ts`'s `ADJUST_POINTS_SCHEMA`.
 * This is a DATA-SHAPE correction, not an accuracy claim: `predict`,
 * `pRedWin`, `redScore`, `blueScore`, `variance` and the match band are
 * untouched everywhere, including on 2026 official play (a full two-arm
 * replay diffed 0 / 18,372 official and 0 / 2,502 non-official values). The
 * published PHASE metrics DO move — this module's own `foldPhases` no longer
 * skips a match whose only defect was the absent field: 5,066 offseason
 * matches across all ten seasons flip from frozen to folding, plus 208
 * official 2026 rows via the league-scoped `phaseScale`, because the one
 * offseason event that precedes official play in its own season
 * (`2026wima`) now steps that shared scale for every subsequent match.
 * MAJOR because a published number moves, even though it is display-only.
 *
 * Bumped 7.0.0 to 8.0.0+baseline. Changelog entry, in the methodology voice:
 *
 *   The rank distributions in the Simulation tab's Before schedule release
 *   view are now computed only from what was known before the event. Before
 *   this version a played event's view also drew on that event's own results
 *   and later ones. An event where any team had no earlier result that season
 *   no longer gets one. An event with no qualification matches, such as a
 *   championship's finals, no longer gets one. Ratings, match predictions and
 *   every other published page are unchanged.
 *
 * MAJOR because published numbers move: the 2026 presim sidecars go from 214
 * to 41, and the 41 that remain change. `predict()`, `pRedWin`, `variance`,
 * the match band and every page body are untouched (a full publisher dry run
 * found all 36,392 page bodies identical once the version string is
 * normalized). Cause and measurements: the debug session
 * event-presim-rp-season-final-leak in .planning/debug/resolved.
 *
 * Bumped 8.0.0 to 9.0.0+baseline. Changelog entry, in the methodology voice:
 *
 *   Ranking point odds for a team with no earlier result this season now
 *   start from the season's average for each bonus measure instead of from
 *   zero, and a team with one result takes the season's variation. Sigma now
 *   continues from a team's previous season instead of starting over, so
 *   Sigma, match bands and ranking point odds early in a season rest on more
 *   than a few matches. The Before schedule release view and the district
 *   point predictions rate a team with no Sigma yet from what SPR predicts for
 *   a team it has not seen, so events with first time teams now get a
 *   forecast. Ratings, win probabilities and winner accuracy are unchanged.
 *
 * MAJOR because published numbers move. Both changes earned promotion on
 * bars pre-registered in quick task 260928-n6i (260928-n6i-RUNLOG.md): the
 * RP cold-team prior's played-row bonus Brier went 0.136178 to 0.134220 (R1);
 * with both on, newly covered pre-event rows scored bonus Brier 0.132851
 * against a season-to-date climatology's 0.140040 (G4b); the district bake
 * priced 135 / 135 / 108 / 82 / 20 events at the five registered instants
 * against 0 / 0 / 1 / 1 / 14 (G5); and every published winner accuracy and
 * Brier figure was exactly equal (G1). `predict()` is untouched, so the
 * level-1 digest reproduces bitwise. STATE_SNAPSHOT_SHAPE_VERSION moved to 17
 * in this same change: the spr league row now carries the RP population
 * summary the live Worker resumes.
 *
 * Bumped 9.0.0 to 10.0.0+baseline (quick task 261004-uyc). Changelog entry, in
 * the methodology voice:
 *
 *   Ranking points are now predicted and learned at offseason events under
 *   the same rules as a regional, so offseason events show ranking point odds
 *   and run the rank simulation. Ratings, win probabilities and scores are
 *   unchanged.
 *
 * MAJOR because published numbers move: offseason rows gain ranking point
 * distributions and per bonus odds they never had, and the ranking point odds
 * of official 2026 events played after the 2026 Israel Team Practice offseason
 * event move a little, because that event now folds into the 2026 ranking point
 * beliefs. `predict()` is untouched, so the level-1 digest reproduces bitwise.
 * No ranking point state crosses a season boundary, so no other season moves.
 * The RP calibration was re-measured as data/baselines/rp-calibration-2026-10a.json.
 *
 * Bumped 10.0.0 to 11.0.0+baseline (quick task 261007-il9). Changelog entry,
 * in the methodology voice:
 *
 *   The Before schedule release view ranks only teams that play or are
 *   scheduled for a qualification match, the field The Blue Alliance ranks. A
 *   demo robot that played only in the playoffs is no longer ranked, and
 *   matches per team follow the real field. A district event registered with
 *   fewer than 24 teams is priced before it starts, with whole alliances
 *   seated from the top seed down and the rest forfeiting. Ratings, win
 *   probabilities and scores are unchanged.
 *
 * MAJOR because published numbers move: the SPR sidecars at the 13 events the
 * todo presim-roster-demo-robots names (261006-2mg) change roster and matches
 * per team (`qualificationRosterKeys` in packages/harness/publish.ts). The
 * bake's short roster rule (`insufficientRosterReason`, the same task) moves no
 * published bake today, because no district event is unstarted at the
 * republish; it reaches 2027 events and rewound Locks stops. `predict()` is
 * untouched, so the level-1 digest reproduces bitwise and only its version
 * string moved.
 *
 * Bumped 11.0.0 to 12.0.0+baseline. Changelog entry, in the methodology voice:
 *
 *   SPR now reads three more things. Each robot's own points, such as climbs
 *   and leaving the start line, count as evidence about that robot alone.
 *   The order teams are picked in at alliance selection moves the picked
 *   teams before the playoffs. The point scale starts fresh each season.
 *   Across 2023 to 2026 winner accuracy rose from 78.08% to 78.79%.
 *
 * MAJOR because every published SPR number moves. STATE_SNAPSHOT_SHAPE_VERSION
 * moved to 19 in this same change: team rows carry the own points offset and
 * the league row carries the season's own points statistics and the picks
 * bookkeeping.
 */
export const SPR_VERSION = "12.0.0+baseline";

/**
 * The two-timescale state, described by what the FROZEN PARAMETERS actually do
 * rather than by the talent-versus-form story it was designed around. Quick
 * task 260910-25c simulated the filter's own variance recursions under
 * `SPR_PARAMS` and found `qSlow = 0.00002` (the floor of its search grid)
 * against `qFast = 0.015`, a 750x ratio:
 *
 *   at steady state pL = 0.0051 and pS = 0.0624, so 92.5% of every rating
 *   update lands in the FAST component — which decays 10% per match
 *   (half-life 6.6 matches) and is then ZEROED at each season boundary.
 *   Over a fresh 60-match season only 22.2% of the evidence the filter
 *   absorbs ever reaches the mean that carries forward.
 *
 * So this is not "underlying quality plus current form". It is an annual
 * re-baseline (`muL`, re-opened each winter by `seasonVar`) plus a ~6.6-match
 * exponential form rating (`muS`) that is discarded every winter. The mechanism
 * is real and earned its +1.05pp; only the names were wrong.
 */
export interface SprPhaseTeamState {
  /** Near-frozen per-team offset; re-opened for a short window each season. */
  readonly muL: number;
  readonly pL: number;
  /** Fast mean-reverting component; carries ~92% of each update, reset yearly. */
  readonly muS: number;
  readonly pS: number;
}

/**
 * A team's total rating state. On top of the slow and fast parts it keeps
 * `muE`, the team's own offset in the points its robot scores alone: how far
 * above or below a robot of its rating it runs on climbs, start line
 * crossings and the like. `predict` never reads the offset; it exists so a
 * robot's own points can be read as evidence about its rating without a team
 * that is simply good or bad at climbing being mistaken for a strong or weak
 * robot overall.
 */
export interface SprTeamState extends SprPhaseTeamState {
  readonly muE: number;
  readonly pE: number;
  /** Covariance of the offset with the slow and the fast part. */
  readonly cEL: number;
  readonly cES: number;
  /** Whether the offset has been given its starting spread this season. */
  readonly soloOpen: boolean;
  /** This season's running mean and count of the team's own point readings. */
  readonly soloMean: number;
  readonly soloCount: number;
}

/**
 * What a season's own point readings look like so far, across all robots:
 * sums of the reading `a` and of the rating `t` of the robot that produced
 * it. From these come the typical reading, how steeply readings rise with
 * rating, and how noisy one reading is. Learned inside the season, so a new
 * game needs no setup.
 */
export interface SprSoloStats {
  readonly n: number;
  readonly sumA: number;
  readonly sumAA: number;
  readonly sumT: number;
  readonly sumTT: number;
  readonly sumTA: number;
  readonly noiseSum: number;
  readonly noiseN: number;
}

const NO_SOLO_STATS: SprSoloStats = { n: 0, sumA: 0, sumAA: 0, sumT: 0, sumTT: 0, sumTA: 0, noiseSum: 0, noiseN: 0 };

/** Per-phase quantities, keyed by the shared `auto`/`teleop`/`endgame` group ids. */
export type SprPhaseRecord<T> = Readonly<Record<ComponentGroupId, T>>;

function phaseRecord<T>(make: (phase: ComponentGroupId) => T): SprPhaseRecord<T> {
  const out = {} as Record<ComponentGroupId, T>;
  for (const phase of COMPONENT_GROUP_IDS) out[phase] = make(phase);
  return out;
}

export interface SprState {
  readonly season: number | null;
  readonly teams: ReadonlyMap<string, SprTeamState>;
  /** Log of the online link temperature. */
  readonly logTau: number;
  /** Online estimate of mean foul-adjusted alliance output, in points. */
  readonly scale: number;
  readonly scaleCount: number;
  readonly solo: SprSoloStats;
  /** Events whose alliance picks have already been read, so they are never read twice. */
  readonly pickedEvents: ReadonlySet<string>;
  /**
   * Rating moves that picks have earned a team but that its row does not hold
   * yet. A pick moves a team that may not be on the field in the match that
   * reveals it, and a team's row changes only when that team plays, which is
   * what lets the live Worker and the rewind files store one row per team per
   * match. So the move waits here and lands the next time the team plays.
   * `predict` counts it from the moment it exists.
   */
  readonly pendingPicks: ReadonlyMap<string, number>;
  /**
   * DISPLAY ONLY. Three independent filters per team -- auto, teleop, endgame --
   * kept in their OWN map, deliberately not inside `teams`. `predict` reads
   * `teams` and never touches anything below this line, so the structural
   * isolation is visible in the type rather than resting on a convention;
   * `bpr.test.ts` pins it with a bit-identity check against the pre-component
   * model.
   *
   * Why this is display-only and not a prediction input: a component split has
   * to read per-season `score_breakdown` field names, and for 2023-2026 those
   * were unseen at design time. Feeding them into `predict` would have made the
   * 78.05% figure stop describing the shipped predictor. See this task's PLAN.md
   * (`.planning/quick/260908-pcm-bpr-display-only-phase-components/`).
   */
  readonly phaseTeams: SprPhaseRecord<ReadonlyMap<string, SprPhaseTeamState>>;
  /** Each phase's own online point scale — auto and endgame are worth far fewer points than teleop, so they cannot share the total's. */
  readonly phaseScale: SprPhaseRecord<number>;
  readonly phaseScaleCount: SprPhaseRecord<number>;
}

const SQRT2PI = Math.sqrt(2 * Math.PI);
const normPdf = (z: number): number => Math.exp(-0.5 * z * z) / SQRT2PI;

/** Abramowitz-Stegun 7.1.26; ~1e-7 absolute accuracy. */
function erf(x: number): number {
  const s = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t *
      Math.exp(-a * a);
  return s * y;
}
/**
 * Exact at z=0 by symmetry, special-cased because the A-S approximation above
 * returns +1.0e-9 rather than 0 there, making `normCdf(0)` come out as
 * 0.5000000005. That residual is numerically irrelevant to Brier or accuracy
 * (the `pRedWin >= 0.5` tiebreak already resolves an even matchup to red), but
 * it is NOT irrelevant to reporting: `packages/core/scoring/brier.ts` detects a
 * no-call by exact equality with 0.5, so without this line a genuinely even
 * prediction is silently recorded as a confident red pick. That hid all 275 of
 * BPR's dead-even cold-start matches (274 in 2016, 1 in 2017) from the
 * published no-call count. Mirrors the same guard the retired Sigma1 core's
 * link functions applied to their own erf-based CDF.
 */
const normCdf = (z: number): number => (z === 0 ? 0.5 : 0.5 * (1 + erf(z / Math.SQRT2)));

function freshPhaseTeam(p: SprParams): SprPhaseTeamState {
  return { muL: p.rookieMean, pL: p.priorVar, muS: 0, pS: p.fastPriorVar };
}

/**
 * A full team row from the four numbers `predict` reads. For callers that
 * rebuild a state only to price matches from it, such as the rewind pricer.
 */
export function sprTeamFromRating(rating: SprPhaseTeamState): SprTeamState {
  return { ...rating, muE: 0, pE: 0, cEL: 0, cES: 0, soloOpen: false, soloMean: 0, soloCount: 0 };
}

function freshTeam(p: SprParams): SprTeamState {
  return { ...freshPhaseTeam(p), muE: 0, pE: 0, cEL: 0, cES: 0, soloOpen: false, soloMean: 0, soloCount: 0 };
}

/**
 * Foul points awarded TO an alliance are earned by the OPPONENT's fouls, so
 * they are opponent-attributable and are removed from the skill signal rather
 * than credited to the alliance that received them. `adjustPoints` is a
 * manual scorekeeper correction, attributable to no robot, and is removed for
 * the same reason (quick task 260910-4bf). `totalPoints`, `foulPoints` and
 * `adjustPoints` were verified present under those exact keys in all ten
 * registered seasons 2016-2026 (every season module's Zod schema declares
 * `adjustPoints: z.number().finite()`); no other breakdown field is touched,
 * deliberately, because field names are not stable across seasons (2026
 * renamed `autoPoints` to `totalAutoPoints`).
 *
 * This reads the raw fields directly rather than through the season
 * component map (`ADJUST_COMPONENT` / `tryParseBreakdownPair`), even though
 * both route to the identical value in every registered season. Two reasons,
 * verified against HEAD before this change landed: `state.season` is `null`
 * for the whole first replayed season (`initState` sets it null, and
 * `carrySeason` only runs when a prior state exists), so a component-map read
 * would make `adjust` invisible for a whole season here while
 * `packages/bpr/data.ts` (which always has `meta.year`) subtracted it —
 * exactly the cross-module divergence this rule must not have. And
 * `componentMapForSeason` throws for an unregistered season, which would turn
 * a future unregistered season into a hard failure of the live update path
 * rather than a degrade-to-zero. The shallow read is numerically identical to
 * the component-map read on every successfully parsed payload. See
 * `packages/bpr/scoringTarget.test.ts` — the only thing holding this
 * implementation and `packages/bpr/data.ts`'s in sync.
 */
export interface ScoreCorrections {
  readonly redFoul: number;
  readonly blueFoul: number;
  readonly redAdjust: number;
  readonly blueAdjust: number;
}

const ZERO_CORRECTIONS: ScoreCorrections = { redFoul: 0, blueFoul: 0, redAdjust: 0, blueAdjust: 0 };

function numberField(alliance: Record<string, unknown>, field: string): number {
  const v = alliance[field];
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function allianceFields(parsed: unknown, side: "red" | "blue"): Record<string, unknown> | null {
  if (parsed === null || typeof parsed !== "object") return null;
  const alliance = (parsed as Record<string, unknown>)[side];
  return alliance !== null && typeof alliance === "object" ? (alliance as Record<string, unknown>) : null;
}

export function correctionsOf(raw: string | null): ScoreCorrections {
  if (raw === null) return ZERO_CORRECTIONS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return ZERO_CORRECTIONS;
  }
  const red = allianceFields(parsed, "red");
  const blue = allianceFields(parsed, "blue");
  return {
    redFoul: red ? numberField(red, "foulPoints") : 0,
    blueFoul: blue ? numberField(blue, "foulPoints") : 0,
    redAdjust: red ? numberField(red, "adjustPoints") : 0,
    blueAdjust: blue ? numberField(blue, "adjustPoints") : 0,
  };
}

interface AllianceView<T extends SprPhaseTeamState = SprPhaseTeamState> {
  mu: number;
  pv: number;
  keys: string[];
  states: T[];
  /** Weights defining the alliance's predicted output. Always hard-ranked. */
  weights: number[];
  /**
   * Weights allocating the innovation across teams in `foldRatings`. Identical
   * to `weights` unless `softCredit` is on.
   */
  creditWeights: number[];
}

/**
 * `base` = [1, w2, w3] evaluated at a fractional, 1-indexed rank. At integer
 * ranks this returns the base entry exactly, which is what makes softCredit
 * collapse onto the hard assignment whenever the ordering is certain.
 */
function interpolateWeight(base: readonly number[], rank: number): number {
  const last = base.length - 1;
  const r = Math.min(last + 1, Math.max(1, rank));
  const lo = Math.min(last, Math.floor(r - 1));
  const hi = Math.min(last, lo + 1);
  const t = r - 1 - lo;
  return (base[lo] ?? 1) + t * ((base[hi] ?? 1) - (base[lo] ?? 1));
}

/**
 * Rank weighting. Teams are ranked within their alliance and contribute with
 * weights (1, w2, w3), renormalized to sum to 3 so the scale-free property
 * survives any alliance size.
 *
 * WHAT THIS ACTUALLY DOES, corrected by quick task 260910-25c. The docstring
 * here used to call this "anti-additivity" and justify it as field congestion —
 * "three elite scorers do not add linearly". The renormalization inverts that.
 * With w2=0.7, w3=0.5 the live weights are (1.3636, 0.9545, 0.6818), and the
 * LARGEST weight is matched to the LARGEST rating, so by Chebyshev's sum
 * inequality the weighted sum is >= the plain sum for EVERY alliance, with
 * equality only when all three ratings are identical:
 *
 *   (1.00, 1.00, 1.00) -> 3.000 vs 3.000 plain   (1.000x)
 *   (1.20, 1.00, 0.80) -> 3.136 vs 3.000 plain   (1.046x)
 *   (2.00, 1.00, 0.50) -> 4.023 vs 3.500 plain   (1.149x)
 *   (3.00, 0.60, 0.40) -> 4.936 vs 4.000 plain   (1.234x)
 *
 * So this is a SPREAD AMPLIFIER, not a suppressor: it says a star-plus-two-weak
 * alliance outscores three mediocre robots of the same total rating. That is a
 * real empirical claim the design era endorsed at +0.53pp — it is simply the
 * opposite of the mechanism this comment used to assert.
 *
 * Two known artifacts, documented rather than fixed (fixing either needs a
 * re-tune, and BPR tuning is closed):
 *   - the weights are a STEP function of a noisy ordering, so teammates whose
 *     ratings differ by 1e-9 receive weights differing by 43%;
 *   - exact ties fall through to the ascending-index tiebreak below, so three
 *     equally-rated teams (any all-rookie alliance) give driver station 1 twice
 *     the Kalman credit of station 3 on identical evidence.
 */
function viewOfMap<T extends SprPhaseTeamState>(
  teams: { get(key: string): T | undefined },
  keys: readonly string[],
  p: SprParams,
  fresh: (p: SprParams) => T,
): AllianceView<T> {
  const states: T[] = [];
  const mus: number[] = [];
  const kept: string[] = [];
  for (const k of keys) {
    const s = teams.get(k) ?? fresh(p);
    states.push(s);
    kept.push(k);
    mus.push(s.muL + s.muS);
  }
  const n = states.length;
  const base = [1, p.w2, p.w3];
  const order = mus.map((_, i) => i).sort((a, b) => (mus[b] ?? 0) - (mus[a] ?? 0) || a - b);
  let raw = 0;
  for (let rank = 0; rank < n; rank += 1) raw += base[Math.min(rank, base.length - 1)] ?? 1;
  const norm = raw > 0 ? 3 / raw : 1;

  const weights = new Array<number>(n).fill(1);
  for (let rank = 0; rank < n; rank += 1) {
    const idx = order[rank];
    if (idx === undefined) continue;
    weights[idx] = (base[Math.min(rank, base.length - 1)] ?? 1) * norm;
  }

  let creditWeights = weights;
  if (p.softCredit) {
    const rawCredit = new Array<number>(n).fill(1);
    for (let i = 0; i < n; i += 1) {
      const si = states[i];
      if (si === undefined) continue;
      let expected = 1;
      for (let j = 0; j < n; j += 1) {
        if (i === j) continue;
        const sj = states[j];
        if (sj === undefined) continue;
        const sd = Math.sqrt(Math.max(si.pL + si.pS + sj.pL + sj.pS, 1e-12));
        expected += normCdf(((mus[j] ?? 0) - (mus[i] ?? 0)) / sd);
      }
      rawCredit[i] = interpolateWeight(base, expected);
    }
    let creditSum = 0;
    for (const w of rawCredit) creditSum += w;
    const creditNorm = creditSum > 0 ? 3 / creditSum : 1;
    creditWeights = rawCredit.map((w) => w * creditNorm);
  }

  let mu = 0;
  let pv = 0;
  for (let i = 0; i < n; i += 1) {
    const s = states[i];
    const w = weights[i];
    if (s === undefined || w === undefined) continue;
    mu += w * (mus[i] ?? 0);
    pv += w * w * (s.pL + s.pS);
  }
  return { mu, pv, keys: kept, states, weights, creditWeights };
}

function freshTeamMap<T>(teams: readonly string[], fresh: (p: SprParams) => T): Map<string, T> {
  const map = new Map<string, T>();
  for (const t of teams) map.set(t, fresh(SPR_PARAMS));
  return map;
}

function initState(teams: string[]): SprState {
  return {
    season: null,
    teams: freshTeamMap(teams, freshTeam),
    logTau: Math.log(SPR_PARAMS.tau0),
    scale: 0,
    scaleCount: 0,
    solo: NO_SOLO_STATS,
    pickedEvents: new Set(),
    pendingPicks: new Map(),
    phaseTeams: phaseRecord(() => freshTeamMap(teams, freshPhaseTeam)),
    phaseScale: phaseRecord(() => 0),
    phaseScaleCount: phaseRecord(() => 0),
  };
}

function predict(state: SprState, match: UpcomingMatch): Prediction {
  const p = SPR_PARAMS;
  const teams = withPicks(state, pickMoves(state, match, p), p);
  const red = viewOfMap(teams, remapDemoTeams(match.redTeams), p, freshTeam);
  const blue = viewOfMap(teams, remapDemoTeams(match.blueTeams), p, freshTeam);

  const d = red.mu - blue.mu;
  const v = red.pv + blue.pv + 2 * p.obsSd ** 2;
  const tau = Math.exp(state.logTau);
  const z = d / (tau * Math.sqrt(Math.max(v, 1e-9)));
  const pRedWin = Math.min(1 - 1e-6, Math.max(1e-6, normCdf(z)));

  // Ratings are scale-free; multiply back into points for display. Before any
  // match has been folded the scale is unknown, and 0 is the honest answer -
  // never a guessed constant.
  const unit = state.scale / 3;

  // Display-time variance calibration. `z` and `pRedWin` above are computed
  // from the RAW `v` and are untouched by this; only what we emit is rescaled.
  // See `displaySdFactor`'s doc comment for the measurement and the reasoning.
  const cRed = displaySdFactor(red.mu);
  const cBlue = displaySdFactor(blue.mu);
  const redOwn = (red.pv + p.obsSd ** 2) * cRed * cRed;
  const blueOwn = (blue.pv + p.obsSd ** 2) * cBlue * cBlue;

  return {
    winner: pRedWin >= 0.5 ? "red" : "blue",
    pRedWin,
    redScore: red.mu * unit,
    blueScore: blue.mu * unit,
    // The margin variance is the sum of the two calibrated alliance variances.
    // Summing them is what the model already assumed, and 260910-25c confirmed
    // the assumption holds: corr(z_red, z_blue) = 0.011.
    variance: (redOwn + blueOwn) * unit * unit,
    redScoreVarianceOwn: redOwn * unit * unit,
    blueScoreVarianceOwn: blueOwn * unit * unit,
  };
}

/**
 * One step of the online point-scale estimate. Extracted verbatim from the
 * total path so the phase filters use the SAME rule rather than a second
 * transcription of it.
 */
function stepScale(
  prevScale: number,
  prevCount: number,
  obsMean: number,
  minLr: number,
): { scale: number; count: number } {
  const count = prevCount + 1;
  const seed = prevCount === 0 ? Math.max(obsMean, 1) : prevScale;
  const lr = Math.max(minLr, 1 / (count + 1));
  return { scale: seed + lr * (obsMean - seed), count };
}

/**
 * The rank-weighted Kalman fold for ONE match, over one team map. Both
 * alliances are scored against the PRE-match state, so the two observations
 * within a match cannot inform each other.
 *
 * Shared by the total filter and the three phase filters. Extracted rather
 * than copied specifically so a phase can never drift onto slightly different
 * math than the quantity it decomposes.
 */
function foldRatings(
  teams: ReadonlyMap<string, SprPhaseTeamState>,
  red: AllianceView,
  blue: AllianceView,
  redOut: number,
  blueOut: number,
  sc: number,
  p: SprParams,
): Map<string, SprPhaseTeamState> {
  const next = new Map(teams);
  const corrections = new Map<string, SprPhaseTeamState>();

  for (const [side, out] of [
    [red, redOut],
    [blue, blueOut],
  ] as const) {
    const u = (3 * out) / sc;
    const innov = u - side.mu;
    const sTot = side.pv + p.obsSd ** 2;
    for (let i = 0; i < side.states.length; i += 1) {
      const s = side.states[i];
      const w = side.creditWeights[i];
      const key = side.keys[i];
      if (s === undefined || w === undefined || key === undefined) continue;
      // Observation row is H_i = w, so the gain carries the same weight: a
      // team the model believes contributes less also absorbs less surprise.
      // Under softCredit this is the EXPECTED-rank weight rather than the
      // sorted one, deliberately breaking strict Kalman consistency with
      // `side.mu` above — see packages/bpr/model.ts's softCredit doc.
      const kL = (w * s.pL) / sTot;
      const kS = (w * s.pS) / sTot;
      const prior = corrections.get(key) ?? s;
      corrections.set(key, {
        muL: prior.muL + kL * innov,
        muS: prior.muS + kS * innov,
        pL: Math.max(1e-6, prior.pL - kL * w * s.pL),
        pS: Math.max(1e-6, prior.pS - kS * w * s.pS),
      });
    }
  }

  // --- process noise, per match played ---
  for (const [key, s] of corrections) {
    next.set(key, {
      muL: s.muL,
      pL: s.pL + p.qSlow,
      muS: s.muS * p.rhoFast,
      pS: p.rhoFast ** 2 * s.pS + p.qFast,
    });
  }
  return next;
}

/** One alliance's output in one phase: its group components, summed. */
function phaseOutput(components: Readonly<Record<string, number>>, season: number, phase: ComponentGroupId): number {
  let total = 0;
  for (const name of componentsInGroup(season, phase)) total += components[name] ?? 0;
  return total;
}

/**
 * DISPLAY ONLY (see `SprState.phaseTeams`). Folds this match into the three
 * phase filters and returns the replacement phase state.
 *
 * Returns the state UNCHANGED, rather than folding zeros, whenever the phase
 * observation is not genuinely available: no season yet, no breakdown on the
 * match, or a breakdown that fails its season schema (measured at ~21% of
 * offseason matches carrying one, before quick task 260920-qgg; the absent-
 * `adjustPoints` slice of that population now parses instead of skipping —
 * see `SPR_VERSION`'s 7.0.0 paragraph).
 *
 * Q-6 (260920-qgg): should the remaining skipped population get an
 * EPA-style residual fallback (`distributeResidual`) instead of being
 * skipped outright? NO, and this stays out of scope. EPA's fallback exists
 * because EPA's components ARE its rating and a dropped match is a dropped
 * observation it cannot afford to lose; SPR's phases are display-only, and
 * an absent key already renders as "not measured" — the honest claim. After
 * 260920-qgg the surviving skipped matches are missing real SCORING
 * components (2022's cargo/foul/taxi/endgame, 2023's charge-station triple,
 * 2024's note/stage/park fields), so a proportional split would publish an
 * IMPUTED auto/teleop/endgame value as though it had been observed — a worse
 * defect than the frozen value this fix corrects. It would also add a
 * noise/weighting knob of exactly the kind this project has repeatedly
 * declined for SPR (see `feedback_never_tune_bpr` — a residual-fallback
 * weight is tuning-shaped even if never literally searched).
 */
function foldPhases(
  state: SprState,
  result: MatchResult,
  p: SprParams,
): Pick<SprState, "phaseTeams" | "phaseScale" | "phaseScaleCount"> {
  const unchanged = {
    phaseTeams: state.phaseTeams,
    phaseScale: state.phaseScale,
    phaseScaleCount: state.phaseScaleCount,
  };
  const season = state.season;
  if (season === null) return unchanged;

  const parsed = tryParseBreakdownPair(season, result.scoreBreakdownRaw);
  if (parsed.kind !== "parsed") return unchanged;

  const teams: Record<ComponentGroupId, ReadonlyMap<string, SprPhaseTeamState>> = { ...state.phaseTeams };
  const scales: Record<ComponentGroupId, number> = { ...state.phaseScale };
  const counts: Record<ComponentGroupId, number> = { ...state.phaseScaleCount };

  for (const phase of COMPONENT_GROUP_IDS) {
    const redOut = phaseOutput(parsed.red, season, phase);
    const blueOut = phaseOutput(parsed.blue, season, phase);

    const stepped = stepScale(scales[phase], counts[phase], (redOut + blueOut) / 2, p.scaleMinLr);
    scales[phase] = stepped.scale;
    counts[phase] = stepped.count;

    const current = teams[phase];
    // Ranked WITHIN the phase, deliberately: the best auto robot on an
    // alliance is not necessarily its best robot overall, so reusing the
    // total's ordering here would misattribute a specialist.
    const red = viewOfMap(current, result.redTeams, p, freshPhaseTeam);
    const blue = viewOfMap(current, result.blueTeams, p, freshPhaseTeam);
    teams[phase] = foldRatings(current, red, blue, redOut, blueOut, Math.max(stepped.scale, 1e-6), p);
  }

  return { phaseTeams: teams, phaseScale: scales, phaseScaleCount: counts };
}

function update(state: SprState, rawResult: MatchResult): SprState {
  // Preseason Week 0 is predicted, never folded (`foldsIntoRatings`): no
  // rating, no scale and no link-temperature step.
  if (!foldsIntoRatings(rawResult.eventType)) return state;
  // The Off-Season Demo Team exclusion OPR and EPA have applied since
  // 2026-08-29 (`demoTeams.ts`), which this module predated. A fully-demo
  // alliance, placeholder slots included, is a non-contest, so the whole match
  // is skipped: no rating, no scale and no link-temperature step. Otherwise
  // every demo or placeholder slot reads and folds the one shared pseudo
  // entity, so 30 fictional keys never become 30 learned teams. `predict`
  // applies the same remap, so a demo slot is priced by the entity it trains.
  if (isFullyDemoAlliance(rawResult.redTeams) || isFullyDemoAlliance(rawResult.blueTeams)) return state;
  const result: MatchResult = {
    ...rawResult,
    redTeams: remapDemoTeams(rawResult.redTeams),
    blueTeams: remapDemoTeams(rawResult.blueTeams),
  };
  const p = SPR_PARAMS;

  const { redFoul, blueFoul, redAdjust, blueAdjust } = correctionsOf(result.scoreBreakdownRaw);
  const redOut = result.redScore - redFoul - redAdjust;
  const blueOut = result.blueScore - blueFoul - blueAdjust;

  // --- point scale: this season's running mean alliance output. `carrySeason`
  // restarts the count, so a new game's scoring level is learned from its own
  // first matches and never dragged toward last year's. ---
  const { scale, count: scaleCount } = stepScale(state.scale, state.scaleCount, (redOut + blueOut) / 2, 0);
  const sc = Math.max(scale, 1e-6);

  // Picks this event has not folded yet are read first, exactly as `predict` read them.
  const moves = pickMoves(state, result, p);
  const lookup = withPicks(state, moves, p);
  const red = viewOfMap(lookup, result.redTeams, p, freshTeam);
  const blue = viewOfMap(lookup, result.blueTeams, p, freshTeam);

  // --- link temperature: online gradient descent on log loss ---
  const d = red.mu - blue.mu;
  const v = red.pv + blue.pv + 2 * p.obsSd ** 2;
  const tau = Math.exp(state.logTau);
  const z = d / (tau * Math.sqrt(Math.max(v, 1e-9)));
  const pRed = Math.min(1 - 1e-6, Math.max(1e-6, normCdf(z)));
  const outcome = result.winner === "red" ? 1 : result.winner === "blue" ? 0 : 0.5;
  const grad = ((pRed - outcome) * normPdf(z) * z) / Math.max(pRed * (1 - pRed), 1e-6);
  const logTau = Math.min(
    Math.log(5),
    Math.max(Math.log(0.2), state.logTau + p.tauLr * grad),
  );

  const own = soloReadings(result);
  const folded = foldTotal(red, blue, redOut, blueOut, sc, state.solo, own.red, own.blue, p);
  const next = new Map(state.teams);
  // A team that just played now holds its pick move in its own row.
  const pendingPicks = new Map(state.pendingPicks);
  if (moves !== null) for (const [key, move] of moves) pendingPicks.set(key, (pendingPicks.get(key) ?? 0) + move);
  for (const [key, s] of folded.teams) {
    next.set(key, s);
    pendingPicks.delete(key);
  }

  return {
    season: state.season,
    teams: next,
    logTau,
    scale,
    scaleCount,
    solo: folded.solo,
    pickedEvents: moves === null ? state.pickedEvents : new Set([...state.pickedEvents, result.eventKey]),
    pendingPicks,
    // Display-only, and deliberately last: nothing above reads a phase.
    ...foldPhases(state, result, p),
  };
}

/**
 * Alliance selection as evidence. The picking teams have scouting data no
 * score sheet holds, so the order they pick in says something the model does
 * not know. Within each round of picks, every picked team moves part of the
 * way toward the rating the model itself holds at that pick's place in the
 * order: the first team picked toward the best rating among that round's
 * picks, and so on down. A team the model is unsure of moves more. Captains
 * are seeded by rank, not picked, so they are left alone.
 *
 * Returns each picked team's move in its slow rating, an empty map when the
 * picks hold nothing to read, and `null` when this match carries no picks or
 * its event's picks were already read. Pure: `update` is what records that an
 * event was read.
 */
function pickMoves(state: SprState, match: UpcomingMatch, p: SprParams): Map<string, number> | null {
  const picks = match.alliancePicks;
  if (picks === undefined || match.compLevel === "qm" || state.pickedEvents.has(match.eventKey)) return null;
  const moves = new Map<string, number>();
  const first: string[] = [];
  const second: string[] = [];
  for (const alliance of picks) {
    const team = alliance[1];
    if (team !== undefined) first.push(team);
  }
  // The second round runs in reverse seed order.
  for (let i = picks.length - 1; i >= 0; i -= 1) {
    const team = picks[i]?.[2];
    if (team !== undefined) second.push(team);
  }
  for (const round of [first, second]) {
    // Too few picks to call an order.
    if (round.length < 4) continue;
    const keys = remapDemoTeams(round);
    const teams = withPicks(state, moves, p);
    const states = keys.map((key) => teams.get(key) ?? freshTeam(p));
    const sorted = states.map((s) => s.muL + s.muS).sort((a, b) => b - a);
    states.forEach((s, i) => {
      const key = keys[i];
      const target = sorted[i];
      if (key === undefined || target === undefined) return;
      const variance = s.pL + s.pS;
      const gain = (p.pickGain * variance) / (variance + p.priorVar);
      moves.set(key, (moves.get(key) ?? 0) + gain * (target - (s.muL + s.muS)));
    });
  }
  return moves;
}

/** The team map as the model believes it: each row plus any pick move it has not absorbed yet. */
function withPicks(
  state: SprState,
  moves: ReadonlyMap<string, number> | null,
  p: SprParams,
): { get(key: string): SprTeamState | undefined } {
  if (state.pendingPicks.size === 0 && (moves === null || moves.size === 0)) return state.teams;
  return {
    get: (key) => {
      const move = (state.pendingPicks.get(key) ?? 0) + (moves?.get(key) ?? 0);
      const s = state.teams.get(key);
      if (move === 0) return s;
      const base = s ?? freshTeam(p);
      return { ...base, muL: base.muL + move };
    },
  };
}

/** Each robot's own points for both alliances, or `null` where they cannot be read. */
function soloReadings(result: MatchResult): { red: number[] | null; blue: number[] | null } {
  if (result.scoreBreakdownRaw === null) return { red: null, blue: null };
  // The event key carries the year, which `state.season` does not during the first replayed season.
  const season = Number(result.eventKey.slice(0, 4));
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.scoreBreakdownRaw);
  } catch {
    return { red: null, blue: null };
  }
  return {
    red: soloPoints(season, parsed, "red", result.redTeams.length),
    blue: soloPoints(season, parsed, "blue", result.blueTeams.length),
  };
}

/** One team's working copy during a fold: means and covariance of [offset, slow, fast]. */
interface Work {
  readonly x: [number, number, number];
  readonly P: number[];
  open: boolean;
  soloMean: number;
  soloCount: number;
}

function workOf(s: SprTeamState): Work {
  return {
    x: [s.muE, s.muL, s.muS],
    // Slow and fast are kept uncorrelated, as the frozen parameters assume.
    P: [s.pE, s.cEL, s.cES, s.cEL, s.pL, 0, s.cES, 0, s.pS],
    open: s.soloOpen,
    soloMean: s.soloMean,
    soloCount: s.soloCount,
  };
}

function quadOf(w: Work, h: readonly [number, number, number]): number {
  let total = 0;
  for (let a = 0; a < 3; a += 1) for (let b = 0; b < 3; b += 1) total += (h[a] ?? 0) * (h[b] ?? 0) * (w.P[a * 3 + b] ?? 0);
  return total;
}

/** Fold one scalar reading with row `h` into one team. */
function observe(w: Work, h: readonly [number, number, number], innov: number, sTot: number): void {
  const g = [0, 0, 0];
  for (let a = 0; a < 3; a += 1) for (let b = 0; b < 3; b += 1) g[a] = (g[a] ?? 0) + (w.P[a * 3 + b] ?? 0) * (h[b] ?? 0);
  for (let a = 0; a < 3; a += 1) {
    w.x[a as 0 | 1 | 2] += ((g[a] ?? 0) / sTot) * innov;
    for (let b = 0; b < 3; b += 1) w.P[a * 3 + b] = (w.P[a * 3 + b] ?? 0) - ((g[a] ?? 0) * (g[b] ?? 0)) / sTot;
  }
  w.P[5] = 0;
  w.P[7] = 0;
  if ((w.P[0] ?? 0) < 0) w.P[0] = 0;
  if ((w.P[4] ?? 0) < 1e-6) w.P[4] = 1e-6;
  if ((w.P[8] ?? 0) < 1e-6) w.P[8] = 1e-6;
}

/** The season's own point readings so far, reduced to what the fold needs. */
function soloShape(stats: SprSoloStats, p: SprParams): { phi: number; mT: number; slope: number; noise: number; spread: number; ready: boolean } {
  const n = stats.n;
  const phi = n > 0 ? stats.sumA / n : 0;
  const mT = n > 0 ? stats.sumT / n : 1;
  const varT = n > 0 ? Math.max(stats.sumTT / n - mT * mT, 1e-9) : 1;
  // How steeply a robot's own points rise with its rating.
  const slope = n > 0 ? Math.max(0, (stats.sumTA / n - mT * phi) / varT) : 0;
  // How much one reading of the same robot moves from match to match.
  const noise = stats.noiseN > 0 ? stats.noiseSum / stats.noiseN : 0;
  const residual = n > 0 ? stats.sumAA / n - phi * phi - slope * slope * varT : 0;
  // How much teams of the same rating differ in their own points.
  const spread = Math.max(residual - noise, 0.05 * noise);
  return { phi, mT, slope, noise, spread, ready: n >= p.soloWarmup && stats.noiseN > 50 && noise > 1e-9 };
}

/**
 * The total filter's fold for one match.
 *
 * Where each robot's own points are known, the alliance score is read in two
 * steps. First each robot's own points are a reading of that one robot: a
 * robot of rating t is expected to score `phi + slope * (t - mT)` plus its own
 * offset. Then what is left of the alliance score once those points are taken
 * out, the shared part, is split by credit as the whole score used to be.
 * Where they are not known the whole score is split by credit.
 *
 * Both alliances are scored against the pre-match state, so the two
 * observations within one match cannot inform each other.
 */
function foldTotal(
  red: AllianceView<SprTeamState>,
  blue: AllianceView<SprTeamState>,
  redOut: number,
  blueOut: number,
  sc: number,
  stats: SprSoloStats,
  redSolo: readonly number[] | null,
  blueSolo: readonly number[] | null,
  p: SprParams,
): { teams: Map<string, SprTeamState>; solo: SprSoloStats } {
  const R = p.obsSd ** 2;
  const shape = soloShape(stats, p);
  const work = new Map<string, Work>();
  for (const side of [red, blue]) {
    side.keys.forEach((key, i) => {
      const s = side.states[i];
      if (s !== undefined && !work.has(key)) work.set(key, workOf(s));
    });
  }
  const at = (key: string): Work => work.get(key) as Work;

  const seen: Array<[Work, number, number]> = [];
  const plans = ([[red, redOut, redSolo], [blue, blueOut, blueSolo]] as const).map(([side, out, solo]) => {
    const n = side.keys.length;
    // A demo slot shares one pseudo team, and a shared team has no own points.
    const distinct = new Set(side.keys).size === n;
    const a = solo !== null && solo.length === n && distinct ? solo.map((points) => (3 * points) / sc) : null;
    if (a !== null) {
      side.keys.forEach((key, i) => {
        const s = side.states[i];
        const reading = a[i];
        if (s !== undefined && reading !== undefined) seen.push([at(key), reading, s.muL + s.muS]);
      });
    }
    const u = (3 * out) / sc;
    return { side, u, a: shape.ready ? a : null, innov: u - side.mu, sTot: side.pv + R };
  });

  for (const { side, u, a, innov, sTot } of plans) {
    if (a === null) {
      const credit = new Map<string, number>();
      side.keys.forEach((key, i) => credit.set(key, (credit.get(key) ?? 0) + (side.creditWeights[i] ?? 0)));
      for (const [key, c] of credit) observe(at(key), [0, c, c], innov, sTot);
      continue;
    }
    const rA = p.soloTrust * shape.noise;
    side.keys.forEach((key, i) => {
      const w = at(key);
      if (!w.open) {
        // The offset starts each season knowing nothing, as wide as teams differ.
        w.P[0] = shape.spread;
        w.P[1] = 0; w.P[2] = 0; w.P[3] = 0; w.P[6] = 0;
        w.open = true;
      }
      const h: [number, number, number] = [1, shape.slope, shape.slope];
      const expected = shape.phi + shape.slope * (w.x[1] + w.x[2] - shape.mT) + w.x[0];
      observe(w, h, (a[i] ?? 0) - expected, quadOf(w, h) + rA);
    });
    let rest = u;
    let mean = 0;
    let variance = 0;
    side.keys.forEach((key, i) => {
      const w = at(key);
      const t = w.x[1] + w.x[2];
      const weight = (side.weights[i] ?? 0) - shape.slope;
      rest -= a[i] ?? 0;
      mean += (side.weights[i] ?? 0) * t - (shape.phi + shape.slope * (t - shape.mT) + w.x[0]);
      variance += quadOf(w, [-1, weight, weight]);
    });
    // The own points carried part of the score's noise, so the shared part
    // carries less, but never less than a quarter of the whole.
    const sRest = Math.max(variance, 0) + Math.max(R - 3 * rA, 0.25 * R);
    side.keys.forEach((key, i) => {
      const c = (side.creditWeights[i] ?? 0) - shape.slope;
      observe(at(key), [-1, c, c], rest - mean, sRest);
    });
  }

  // Season statistics, updated after use so they never see this match early.
  let { n, sumA, sumAA, sumT, sumTT, sumTA, noiseSum, noiseN } = stats;
  for (const [w, reading, t] of seen) {
    n += 1;
    sumA += reading; sumAA += reading * reading; sumT += t; sumTT += t * t; sumTA += t * reading;
    if (w.soloCount > 0) {
      // (reading - running mean)^2 has expectation noise * (1 + 1/count).
      noiseSum += ((reading - w.soloMean) ** 2 * w.soloCount) / (w.soloCount + 1);
      noiseN += 1;
    }
    w.soloCount += 1;
    w.soloMean += (reading - w.soloMean) / w.soloCount;
  }

  const teams = new Map<string, SprTeamState>();
  for (const [key, w] of work) {
    // Process noise, per match played.
    teams.set(key, {
      muE: w.x[0],
      muL: w.x[1],
      muS: w.x[2] * p.rhoFast,
      pE: w.P[0] ?? 0,
      cEL: w.P[1] ?? 0,
      cES: (w.P[2] ?? 0) * p.rhoFast,
      pL: (w.P[4] ?? 0) + p.qSlow,
      pS: p.rhoFast ** 2 * (w.P[8] ?? 0) + p.qFast,
      soloOpen: w.open,
      soloMean: w.soloMean,
      soloCount: w.soloCount,
    });
  }
  return { teams, solo: { n, sumA, sumAA, sumT, sumTT, sumTA, noiseSum, noiseN } };
}

/**
 * Season carryover, the single largest component of the model (+1.80pp on
 * design years). Measured persistence of team strength across a season
 * boundary is r = 0.62-0.81, and it did NOT decay across the two-year COVID
 * gap (2020->2022, r = 0.739, higher than any single-year transition before
 * it) - team strength in FRC behaves like a property of the program rather
 * than of the current student roster.
 */
function carrySeason(state: SprState, boundary: SeasonBoundary): SprState {
  const p = SPR_PARAMS;
  if (boundary.isColdStart) {
    return {
      season: boundary.toSeason,
      teams: new Map(),
      logTau: Math.log(p.tau0),
      scale: 0,
      scaleCount: 0,
      solo: NO_SOLO_STATS,
      pickedEvents: new Set(),
      pendingPicks: new Map(),
      phaseTeams: phaseRecord(() => new Map()),
      phaseScale: phaseRecord(() => 0),
      phaseScaleCount: phaseRecord(() => 0),
    };
  }
  const carryPhase = (s: SprPhaseTeamState): SprPhaseTeamState => ({
    // The slow mean carries untouched; only its uncertainty reopens.
    muL: s.muL,
    pL: s.pL + p.seasonVar,
    muS: 0,
    pS: p.fastPriorVar,
  });
  const carried = new Map<string, SprTeamState>();
  // A team's own points belong to a game, so the offset starts over.
  for (const [key, s] of state.teams) carried.set(key, { ...freshTeam(p), ...carryPhase(s) });
  const carryPhaseTeams = (teams: ReadonlyMap<string, SprPhaseTeamState>): Map<string, SprPhaseTeamState> => {
    const out = new Map<string, SprPhaseTeamState>();
    for (const [key, s] of teams) out.set(key, carryPhase(s));
    return out;
  };
  // The scale's value carries only so a rating can still be shown in points
  // before the new season's first match. Its count restarts, so that first
  // match replaces it outright.
  return {
    season: boundary.toSeason,
    teams: carried,
    logTau: state.logTau,
    scale: state.scale,
    scaleCount: 0,
    solo: NO_SOLO_STATS,
    pickedEvents: new Set(),
    pendingPicks: new Map(),
    // The display-only phases keep their own trailing scales and counts.
    phaseTeams: phaseRecord((phase) => carryPhaseTeams(state.phaseTeams[phase])),
    phaseScale: state.phaseScale,
    phaseScaleCount: state.phaseScaleCount,
  };
}

/**
 * One team's published TOTAL at `unit` points per rating unit. The one
 * transcription of that formula: `teamMetrics` and `unseenTeamMetrics` both
 * call it, so the rookie rating below cannot drift from a published total.
 */
function totalMetricOf(s: SprPhaseTeamState, unit: number): TeamMetric {
  return {
    value: (s.muL + s.muS) * unit,
    spread: Math.sqrt(Math.max(s.pL + s.pS, 0)) * unit,
  };
}

/**
 * What `predict` assigns a team the state has never seen, as a TOTAL at this
 * instant: `viewOfMap` reads an absent team as `freshTeam(SPR_PARAMS)`, so its
 * rating is `rookieMean` and its spread `sqrt(priorVar + fastPriorVar)`, times
 * the same contemporaneous `unit` `teamMetrics` uses. Walk-forward by
 * construction: `rookieMean`, `priorVar` and `fastPriorVar` are the frozen
 * 2026-09-08 parameters (chosen on 2016-2022 only) and `unit` is the online
 * scale, which has seen only folded matches.
 *
 * Publishes nothing (`AlgorithmModule.unseenTeamMetrics`); `teamMetrics` is
 * unchanged and still omits every team the state does not hold. Phase keys are
 * absent: they are display-only and nothing prices from them.
 */
function unseenTeamMetrics(state: SprState): TeamMetrics[string] {
  return { [TOTAL_METRIC_KEY]: totalMetricOf(freshTeam(SPR_PARAMS), state.scale / 3) };
}

function teamMetrics(state: SprState, teams?: readonly string[]): TeamMetrics {
  // Points per league-average robot AS OF THIS CALL — a point sample of the
  // rolling global EWMA described in this file's header, not an event-local
  // or season-level constant. Publish calls this per match and keeps each
  // team's value from their own last official match, so every published
  // `value` pairs a team's `r` with the `unit` contemporaneous to it. Those
  // two must stay contemporaneous: pairing one team's `r` with another
  // instant's `unit` produces a number that is neither absolute points nor
  // field-relative (measured 2026-09-10: doing that inverted the NC top 10).
  const unit = state.scale / 3;
  const keys = teams ?? [...state.teams.keys()];
  const out: TeamMetrics = {};
  for (const key of keys) {
    const s = state.teams.get(key);
    if (s === undefined) continue;
    const metrics: TeamMetrics[string] = {
      [TOTAL_METRIC_KEY]: totalMetricOf(s, unit),
    };

    // Display-only phase roll-ups. A phase is emitted only once its own scale
    // has been established by at least one parsed breakdown; before that the
    // key is ABSENT, never 0 -- "not measured" and "scores nothing in auto"
    // are different claims and the client renders them differently.
    for (const phase of COMPONENT_GROUP_IDS) {
      if (state.phaseScaleCount[phase] === 0) continue;
      const ps = state.phaseTeams[phase].get(key);
      if (ps === undefined) continue;
      const phaseUnit = state.phaseScale[phase] / 3;
      metrics[COMPONENT_GROUP_METRIC_KEYS[phase]] = {
        value: (ps.muL + ps.muS) * phaseUnit,
        spread: Math.sqrt(Math.max(ps.pL + ps.pS, 0)) * phaseUnit,
      };
    }

    out[key] = metrics;
  }
  return out;
}

export const spr: AlgorithmModule<SprState> = {
  id: "spr",
  version: SPR_VERSION,
  initState,
  predict,
  update,
  teamMetrics,
  unseenTeamMetrics,
  carrySeason,
  /**
   * Quick task 260910-kco (2026-09-10, ships inside the same 2.0.0 bump as
   * 260910-2pt, before any 2.0.0 artifact was published): season boundaries
   * carry the state as of the season's last OFFICIAL match, so offseason and
   * preseason exhibition play cannot seed the next season's prior — EPA's
   * 260908-615 mechanism. Design-era paired contrast on the production path:
   * accuracy delta −0.0145pp, 95% event-blocked CI [−0.113, +0.079] — a
   * statistical zero, adopted on principle: the frozen research model
   * (`packages/spr/data.ts`) has never loaded an offseason match, so this
   * narrows production's unvalidated deviation from the frozen
   * configuration. Within-season offseason FOLDING is unchanged; only the
   * boundary crossing moves. Rule pre-registered at 0d9c402d before any
   * number existed; full contrast in the 260910-kco planning dir.
   */
  carryFrom: "last-official-match",
};
