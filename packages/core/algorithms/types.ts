/**
 * The shared algorithm contract. The Cloudflare Worker imports it, so no Node
 * only APIs, better-sqlite3 or Cloudflare bindings.
 *
 * `predict` and `update` are pure: neither may mutate `state`. `predict` never
 * sees outcome fields (`toLeakProofUpcoming` in `packages/harness/replay.ts`
 * enforces it in the replay).
 */

export type CompLevel = "qm" | "ef" | "qf" | "sf" | "f";

/** A match with no outcome fields. */
export interface UpcomingMatch {
  matchKey: string;
  eventKey: string;
  compLevel: CompLevel;
  setNumber: number;
  matchNumber: number;
  readonly redTeams: readonly string[];
  readonly blueTeams: readonly string[];
  readonly redSurrogates: readonly string[];
  readonly blueSurrogates: readonly string[];
  /** TBA's `event_type` (tier mapping: `EVENT_TYPE_TIERS`). */
  eventType: number;
  /**
   * TBA's competition week, 0 indexed (0 is "Week 1"), or `null` when TBA gives
   * the event no week. Never use 0 to mean unknown.
   */
  week: number | null;
  /**
   * Alliance selection, one entry per alliance in seed order: captain, first
   * pick, second pick, then any backup. Set only on playoff matches when known.
   * Not an outcome: picks happen before any playoff match.
   */
  alliancePicks?: readonly (readonly string[])[];
}

/** A completed match — the only place outcome fields exist. */
export interface MatchResult extends UpcomingMatch {
  winner: "red" | "blue" | "tie";
  redScore: number;
  blueScore: number;
  redRpEarned: number | null;
  blueRpEarned: number | null;
  /**
   * TBA's `dq_team_keys` per alliance. An outcome field (listed in replay's
   * `OUTCOME_KEYS`). Empty array means no DQ.
   */
  redDqs: readonly string[];
  blueDqs: readonly string[];
  hasScoreBreakdown: boolean;
  /**
   * TBA's `score_breakdown` JSON as given, or `null` when TBA omitted it. An
   * outcome field (listed in replay's `OUTCOME_KEYS`).
   */
  scoreBreakdownRaw: string | null;
}

/** One component's predicted contribution to an alliance's score. */
export interface ComponentPrediction {
  mean: number;
}

export interface Prediction {
  winner: "red" | "blue";
  /** Probability red wins, in [0, 1]. */
  pRedWin: number;
  redScore: number;
  blueScore: number;
  /**
   * `spr` only. Red plus blue score variance. Calibrated for display, so it
   * cannot be used to rebuild `pRedWin`. No page draws it.
   */
  variance?: number;
  /**
   * `spr` only. One alliance's own predicted score variance, in points squared,
   * calibrated for display. Not the sum of its teams' `spread` squares.
   */
  redScoreVarianceOwn?: number;
  blueScoreVarianceOwn?: number;
  /** Component vectors, only for algorithms that split scores (EPA). */
  redComponents?: Record<string, ComponentPrediction>;
  blueComponents?: Record<string, ComponentPrediction>;
  /**
   * `P(RP = i)` at index `i`, for `0..maxRp`, summing to 1. Omitted, never
   * empty, when not modelled. SPR's comes from the level 2 layer, EPA's from its
   * own `predict`. OPR has none.
   */
  redRpPmf?: readonly number[];
  blueRpPmf?: readonly number[];
  /**
   * Chance of earning each bonus, indexed like the season rule module's
   * `bonusNames`. Separate chances, not a distribution: they do not sum to 1 and
   * must never go through `roundPmf`.
   */
  redBonusRp?: readonly number[];
  blueBonusRp?: readonly number[];
  /**
   * `[P(red wins), P(tie), P(blue wins)]`. Lets the rank simulation draw one
   * outcome per match, so both alliances cannot "win" the same draw.
   */
  matchOutcomePmf?: readonly number[];
  /** Red's win or tie ranking points for each `matchOutcomePmf` entry: `[winRp, tieRp, 0]`. */
  redOutcomeRp?: readonly number[];
  /** Blue's counterpart, in the same order: `[0, tieRp, winRp]`. */
  blueOutcomeRp?: readonly number[];
  /** Distribution over the count of bonus ranking points alone (sums to 1), without win or tie points. */
  redBonusRpPmf?: readonly number[];
  blueBonusRpPmf?: readonly number[];
}

/**
 * One team's metric. `spread` (set by `spr` only) is the standard deviation of
 * the rating estimate in points. It never renders: the `±` on the site is Sigma
 * Score, and match bands are the Match Band.
 */
export interface TeamMetric {
  value: number;
  spread?: number;
}

/** Outer key is the team key, inner key the component name. */
export type TeamMetrics = Record<string, Record<string, TeamMetric>>;

/** The component every algorithm must include, so there is always a headline number. */
export const TOTAL_METRIC_KEY = "total";

/** A season rollover. A cold start season has no prior state to carry. */
export interface SeasonBoundary {
  fromSeason: number;
  toSeason: number;
  isColdStart: boolean;
}

/**
 * Parse failures of `score_breakdown`, cumulative and never reset by
 * `carrySeason`. It records the cause; per algorithm skip counters record the
 * effect.
 */
export interface BreakdownParseTelemetry {
  readonly breakdownParseFailureCount: number;
}

export interface AlgorithmModule<S> {
  id: string;
  version: string;
  initState(teams: string[]): S;
  /** Never reads match results. */
  predict(state: S, match: UpcomingMatch): Prediction;
  /** The only place a match's outcome is read. */
  update(state: S, result: MatchResult): S;
  /**
   * Plain data only: the site renders it for every algorithm. Pass `teams` to
   * avoid a full snapshot; omitted means every known team.
   */
  teamMetrics(state: S, teams?: readonly string[]): TeamMetrics;
  /** Carries ratings across a season boundary. OPR has none. */
  carrySeason?(state: S, boundary: SeasonBoundary): S;
  /**
   * Which state `carrySeason` receives: after the season's last replayed match
   * (`"season-final"`, the default) or after its last official match, so
   * exhibition play cannot seed the next season. Only the harness season loops
   * read it.
   */
  carryFrom?: "season-final" | "last-official-match";
  /**
   * What `predict` assumes for a team never seen, as a `TOTAL_METRIC_KEY` row.
   * Publishes no rating. Used to rate roster teams that have no Sigma yet
   * (`packages/harness/sigmaCarry.ts`). Only SPR implements it.
   */
  unseenTeamMetrics?(state: S): TeamMetrics[string];
}
