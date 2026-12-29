/**
 * Keys and Zod schemas for the public JSON files the site reads from R2.
 *
 * Raw numbers only. No field may be a delta between two algorithms, a rank from
 * comparing them, or a judgement about which did better. Pages compute any
 * comparison at render time. `pageArtifacts.test.ts` enforces this.
 *
 * Only SPR publishes uncertainty, as three different quantities:
 *   - `TeamMetric.spread`: standard deviation of one team's rating alone. It
 *     never renders on the site.
 *   - `redScoreVarianceOwn`/`blueScoreVarianceOwn`: the algorithm's predictive
 *     variance for an alliance. Not the sum of the teams' spread squares (rank
 *     weights, observation noise and a strength rescale all enter).
 *   - `redMatchBandVariance`/`blueMatchBandVariance`: the Match Band the site
 *     draws, `roster size × Σ Sigma Score²` (`sigmaScore.ts`).
 */
import { z } from "zod";
import { MetricHistoryRowSchema } from "./metricHistorySchema.js";

/**
 * Bumped when a published shape changes in a way a reader must know about.
 * Adding an optional field, or a new artifact kind, needs no bump. Every page
 * kind shares this one literal, so a bump fails every published object until the
 * whole site is republished.
 *
 * No schema here is `.strict()`, so an unknown or stale key is dropped instead
 * of failing the parse.
 */
export const PAGE_ARTIFACT_SCHEMA_VERSION = 1;

/** The five page kinds `artifactKey` builds a key for. */
export type PageKind = "teams" | "team" | "events" | "event" | "compare";

interface TeamsPageParams {
  page: "teams";
  year: number;
  algorithmId: string;
  version: string;
}
interface TeamPageParams {
  page: "team";
  teamKey: string;
  year: number;
  algorithmId: string;
  version: string;
}
interface EventsPageParams {
  page: "events";
  year: number;
  algorithmId: string;
  version: string;
}
interface EventPageParams {
  page: "event";
  eventKey: string;
  algorithmId: string;
  version: string;
}
/** `compare` has no algorithm segment: it puts all published algorithms side by side. */
interface ComparePageParams {
  page: "compare";
  year: number;
}

export type ArtifactKeyParams = TeamsPageParams | TeamPageParams | EventsPageParams | EventPageParams | ComparePageParams;

/**
 * Thrown when a version lacks the `{codeVersion}+{paramSetName}` shape, so a bad
 * string fails at key build time instead of publishing to a path nothing reads.
 */
export class MissingVersionSeparatorError extends Error {
  constructor(algorithmId: string, version: string) {
    super(
      `artifactKey: algorithm "${algorithmId}"'s version "${version}" does not carry the "{codeVersion}+{paramSetName}" shape (no "+" found)`
    );
    this.name = "MissingVersionSeparatorError";
  }
}

function assertVersionShape(algorithmId: string, version: string): void {
  if (!version.includes("+")) {
    throw new MissingVersionSeparatorError(algorithmId, version);
  }
}

/** The R2 key for a page. The `v1/` prefix lets a future layout sit beside this one. */
export function artifactKey(params: ArtifactKeyParams): string {
  switch (params.page) {
    case "teams":
      assertVersionShape(params.algorithmId, params.version);
      return `v1/teams/${params.year}/${params.algorithmId}@${params.version}.json`;
    case "team":
      assertVersionShape(params.algorithmId, params.version);
      return `v1/team/${params.teamKey}/${params.year}/${params.algorithmId}@${params.version}.json`;
    case "events":
      assertVersionShape(params.algorithmId, params.version);
      return `v1/events/${params.year}/${params.algorithmId}@${params.version}.json`;
    case "event":
      assertVersionShape(params.algorithmId, params.version);
      return `v1/event/${params.eventKey}/${params.algorithmId}@${params.version}.json`;
    case "compare":
      return `v1/compare/${params.year}.json`;
  }
}

/** Every published artifact's top-level stamp. Required, so a mixed generation read is detectable. */
const PagePreambleSchema = z.object({
  schemaVersion: z.literal(PAGE_ARTIFACT_SCHEMA_VERSION),
  /** A short opaque string identifying the publish run that produced this object. */
  generation: z.string().min(1),
  /** ISO timestamp of when this object was computed. */
  computedAt: z.string().min(1),
});

/** The preamble plus algorithm identity. Also used by the as-of objects (`asOfState.ts`). */
export const AlgorithmScopedPreambleSchema = PagePreambleSchema.extend({
  algorithmId: z.string().min(1),
  algorithmVersion: z.string().min(1),
});

/** The rarity tier names. */
const TEAM_METRIC_TIERS = ["rare", "epic", "legendary"] as const;

const TeamMetricSchema = z.object({
  value: z.number(),
  spread: z.number().optional(),
  /**
   * Percentile rank, 0 to 100, on this metric among the whole season pool for
   * this algorithm, never a visible subset. Optional: not every metric or
   * artifact carries one.
   */
  percentile: z.number().min(0).max(100).optional(),
  /**
   * Rarity tier, the compact stand-in for `percentile`. The teams artifact
   * carries only this, to keep its size down. Omitted for Common (below 50), so
   * absent means Common or unranked. Never write "common".
   */
  tier: z.enum(TEAM_METRIC_TIERS).optional(),
});

/** One team's decoded metric. */
type PublishedTeamMetric = z.infer<typeof TeamMetricSchema>;

/** Component name to that team's metric, per `AlgorithmModule.teamMetrics`. */
const MetricsRecordSchema = z.record(z.string(), TeamMetricSchema);

type MetricsRecordOut = z.infer<typeof MetricsRecordSchema>;

/**
 * The one definition of the rarity cuts (Rare 50, Epic 75, Legendary 95). The
 * web app delegates here. `undefined` means no tier box: Common, absent or out
 * of range.
 */
export function publishedTierForPercentile(percentile: number | undefined): "rare" | "epic" | "legendary" | undefined {
  if (percentile === undefined) return undefined;
  if (percentile < 0 || percentile > 100) return undefined;
  if (percentile >= 95) return "legendary";
  if (percentile >= 75) return "epic";
  if (percentile >= 50) return "rare";
  return undefined;
}

/**
 * One display location from TBA's `state_prov` and `country`, or `null` when
 * both are missing. The caller renders the dash.
 */
export function composeEventLocation(stateProv: string | null, country: string | null): string | null {
  if (stateProv !== null && country !== null) return `${stateProv}, ${country}`;
  if (stateProv !== null) return stateProv;
  if (country !== null) return country;
  return null;
}

/**
 * Win, loss, tie over official play only (`isOfficialEventType`): no offseason
 * (99) or Week 0 (100). Those matches still show in a team's events and history.
 */
const RecordSchema = z.object({
  wins: z.number().int().nonnegative(),
  losses: z.number().int().nonnegative(),
  ties: z.number().int().nonnegative(),
});

/** Shared by a teams table row and a team season's `seasonStats`. */
const RecordAndMetricsSchema = z.object({
  record: RecordSchema,
  metrics: MetricsRecordSchema,
});

/** Tolerance for a pmf summing to 1. */
const RP_PMF_SUM_TOLERANCE = 1e-9;

function isValidPmf(pmf: readonly number[] | undefined): boolean {
  if (pmf === undefined) return true; // omitted entirely — valid, means "not modeled"
  if (pmf.length === 0) return false; // an empty array is never a valid distribution
  const sum = pmf.reduce((total, value) => total + value, 0);
  return Math.abs(sum - 1) <= RP_PMF_SUM_TOLERANCE;
}

/** One played match: prediction against result. */
const EventMatchSchema = z
  .object({
    matchKey: z.string().min(1),
    compLevel: z.enum(["qm", "ef", "qf", "sf", "f"]),
    setNumber: z.number().int(),
    matchNumber: z.number().int(),
    /**
     * Sort key in epoch seconds. The browser interleaves `matches` and
     * `upcoming` on it; an upcoming row also shows it as the scheduled time.
     * Optional: absent on older artifacts.
     */
    sortTime: z.number().int().optional(),
    redTeams: z.array(z.string()),
    blueTeams: z.array(z.string()),
    predictedWinner: z.enum(["red", "blue"]),
    pRedWin: z.number(),
    predictedRedScore: z.number(),
    predictedBlueScore: z.number(),
    /** The algorithm's predictive variance for this alliance. SPR only. No page draws it. */
    redScoreVarianceOwn: z.number().optional(),
    blueScoreVarianceOwn: z.number().optional(),
    /**
     * Match Band variance for this alliance, `roster size × Σ Sigma Score²`,
     * using only matches before this one. SPR only, display only. The win odds
     * and rank simulation do not read it.
     */
    redMatchBandVariance: z.number().optional(),
    blueMatchBandVariance: z.number().optional(),
    /**
     * Predicted distribution of the alliance's total ranking points: index `i`
     * is P(exactly `i`), win, tie and bonus points included. Omitted, never
     * empty, when the algorithm models no ranking points. The rank simulation
     * draws from it, so played rows need it too for rewinds.
     */
    redRpPmf: z.array(z.number()).optional(),
    blueRpPmf: z.array(z.number()).optional(),
    /**
     * The one definition of this index order: `[0]` red wins, `[1]` tie, `[2]`
     * blue wins. Always three entries. Lets the rank simulation draw the outcome
     * once, so both alliances cannot win the same draw. Optional for older
     * artifacts: absent must stay absent, never defaulted, or a reader invents a
     * favourite.
     */
    matchOutcomePmf: z.array(z.number()).optional(),
    /**
     * Distribution of the alliance's bonus ranking point count alone. Unlike
     * `redBonusRp`, it sums to 1. Optional for older artifacts.
     */
    redBonusRpPmf: z.array(z.number()).optional(),
    blueBonusRpPmf: z.array(z.number()).optional(),
    /**
     * Predicted chance of each bonus. See `TeamSeasonMatchSchema.redBonusRp`.
     * Absent renders as unknown dots.
     */
    redBonusRp: z.array(z.number().min(0).max(1)).optional(),
    blueBonusRp: z.array(z.number().min(0).max(1)).optional(),
    actualWinner: z.enum(["red", "blue", "tie"]),
    actualRedScore: z.number(),
    actualBlueScore: z.number(),
    /**
     * True when all six robots were on their first appearance ever (stamped by
     * `replay.ts`). Present only when true. Match tables show a dash for it.
     */
    coldStart: z.literal(true).optional(),
    /**
     * TBA's actual total ranking points for the alliance, win or tie points
     * included. Three states: absent (older artifact), `null` (not derivable),
     * or an integer, where 0 is real. Never turn `null` into 0: a summed
     * baseline would then claim no points were earned. Not the same as
     * `EventTeamSchema.rp`, which is a per match average. The sum of this field
     * stands in when that score is absent.
     */
    actualRedRp: z.number().int().nullable().optional(),
    actualBlueRp: z.number().int().nullable().optional(),
    /**
     * Actual bonus outcomes, with the three states of
     * `TeamSeasonMatchSchema.actualRedBonusRp`.
     */
    actualRedBonusRp: z.array(z.boolean()).nullable().optional(),
    actualBlueBonusRp: z.array(z.boolean()).nullable().optional(),
    /**
     * TBA's YouTube video key, verbatim, timestamp suffix included. Absent means
     * no video. Only played matches have one.
     */
    video: z.string().min(1).optional(),
  })
  .refine((row) => isValidPmf(row.redRpPmf), {
    message: "redRpPmf, when present, must be non-empty and sum to 1 within 1e-9",
    path: ["redRpPmf"],
  })
  .refine((row) => isValidPmf(row.blueRpPmf), {
    message: "blueRpPmf, when present, must be non-empty and sum to 1 within 1e-9",
    path: ["blueRpPmf"],
  })
  .refine((row) => isValidPmf(row.matchOutcomePmf), {
    message: "matchOutcomePmf, when present, must be non-empty and sum to 1 within 1e-9",
    path: ["matchOutcomePmf"],
  })
  .refine((row) => isValidPmf(row.redBonusRpPmf), {
    message: "redBonusRpPmf, when present, must be non-empty and sum to 1 within 1e-9",
    path: ["redBonusRpPmf"],
  })
  .refine((row) => isValidPmf(row.blueBonusRpPmf), {
    message: "blueBonusRpPmf, when present, must be non-empty and sum to 1 within 1e-9",
    path: ["blueBonusRpPmf"],
  })
  .refine(
    (row) => {
      const arrays = [row.redBonusRp, row.blueBonusRp, row.actualRedBonusRp, row.actualBlueBonusRp];
      // Absence, not an empty array, means no data.
      return arrays.every((array) => array === undefined || array === null || array.length > 0);
    },
    {
      message:
        "redBonusRp/blueBonusRp/actualRedBonusRp/actualBlueBonusRp, when present as an array, must be non-empty — absence (an omitted key), not emptiness, represents absent data",
      path: ["redBonusRp"],
    }
  )
  .refine(
    (row) => {
      if (row.redBonusRp === undefined || row.blueBonusRp === undefined) return true;
      return row.redBonusRp.length === row.blueBonusRp.length;
    },
    {
      message: "redBonusRp and blueBonusRp, when both present, must have equal length — both alliances share one season's bonus set",
      path: ["redBonusRp"],
    }
  )
  .refine(
    (row) => {
      if (row.actualRedBonusRp === undefined || row.actualRedBonusRp === null) return true;
      if (row.actualBlueBonusRp === undefined || row.actualBlueBonusRp === null) return true;
      return row.actualRedBonusRp.length === row.actualBlueBonusRp.length;
    },
    {
      message:
        "actualRedBonusRp and actualBlueBonusRp, when both present and non-null, must have equal length — both alliances share one season's bonus set",
      path: ["actualRedBonusRp"],
    }
  );

/**
 * A match not yet played. The rank simulation reads this array and the played
 * one, since a rewind starts from matches already played.
 */
export const EventUpcomingMatchSchema = z
  .object({
    matchKey: z.string().min(1),
    compLevel: z.enum(["qm", "ef", "qf", "sf", "f"]),
    setNumber: z.number().int(),
    matchNumber: z.number().int(),
    /** See `EventMatchSchema.sortTime`. */
    sortTime: z.number().int().optional(),
    redTeams: z.array(z.string()),
    blueTeams: z.array(z.string()),
    predictedWinner: z.enum(["red", "blue"]),
    pRedWin: z.number(),
    predictedRedScore: z.number(),
    predictedBlueScore: z.number(),
    /** See `EventMatchSchema.redScoreVarianceOwn`. */
    redScoreVarianceOwn: z.number().optional(),
    blueScoreVarianceOwn: z.number().optional(),
    /** See `EventMatchSchema.redMatchBandVariance`. */
    redMatchBandVariance: z.number().optional(),
    blueMatchBandVariance: z.number().optional(),
    redRpPmf: z.array(z.number()).optional(),
    blueRpPmf: z.array(z.number()).optional(),
    /** See `EventMatchSchema.matchOutcomePmf`. */
    matchOutcomePmf: z.array(z.number()).optional(),
    /** See `EventMatchSchema.redBonusRpPmf`. */
    redBonusRpPmf: z.array(z.number()).optional(),
    blueBonusRpPmf: z.array(z.number()).optional(),
    /** See `TeamSeasonMatchSchema.redBonusRp`. */
    redBonusRp: z.array(z.number().min(0).max(1)).optional(),
    blueBonusRp: z.array(z.number().min(0).max(1)).optional(),
  })
  .refine((row) => isValidPmf(row.redRpPmf), {
    message: "redRpPmf, when present, must be non-empty and sum to 1 within 1e-9",
    path: ["redRpPmf"],
  })
  .refine((row) => isValidPmf(row.blueRpPmf), {
    message: "blueRpPmf, when present, must be non-empty and sum to 1 within 1e-9",
    path: ["blueRpPmf"],
  })
  .refine((row) => isValidPmf(row.matchOutcomePmf), {
    message: "matchOutcomePmf, when present, must be non-empty and sum to 1 within 1e-9",
    path: ["matchOutcomePmf"],
  })
  .refine((row) => isValidPmf(row.redBonusRpPmf), {
    message: "redBonusRpPmf, when present, must be non-empty and sum to 1 within 1e-9",
    path: ["redBonusRpPmf"],
  })
  .refine((row) => isValidPmf(row.blueBonusRpPmf), {
    message: "blueBonusRpPmf, when present, must be non-empty and sum to 1 within 1e-9",
    path: ["blueBonusRpPmf"],
  })
  .refine(
    (row) => {
      const arrays = [row.redBonusRp, row.blueBonusRp];
      return arrays.every((array) => array === undefined || array.length > 0);
    },
    {
      message: "redBonusRp/blueBonusRp, when present, must be non-empty — absence (an omitted key), not emptiness, represents absent data",
      path: ["redBonusRp"],
    }
  )
  .refine(
    (row) => {
      if (row.redBonusRp === undefined || row.blueBonusRp === undefined) return true;
      return row.redBonusRp.length === row.blueBonusRp.length;
    },
    {
      message: "redBonusRp and blueBonusRp, when both present, must have equal length — both alliances share one season's bonus set",
      path: ["redBonusRp"],
    }
  );

export type EventUpcomingMatch = z.infer<typeof EventUpcomingMatchSchema>;

/** A team at an event with its current metrics: the standings table row. */
const EventTeamSchema = z.object({
  teamKey: z.string().min(1),
  teamNumber: z.number().int().optional(),
  nickname: z.string().optional(),
  /**
   * TBA's official rank at this event. Absent when TBA has no ranking. Never
   * fill it from a model order: the name claims it is official. `rank`, `record`
   * and `rp` are independent, since TBA can give one without the others.
   */
  rank: z.number().int().positive().optional(),
  /** TBA's own record, which counts disqualifications and surrogates. Not tallied from `matches`. */
  record: RecordSchema.optional(),
  /**
   * TBA's Ranking Score (`sort_orders[0]`), a per match average. Not the same
   * as a match's `actualRedRp`, which is a point total.
   */
  rp: z.number().optional(),
  metrics: MetricsRecordSchema,
});

/**
 * A team season's match row. Result and later fields are optional so unplayed
 * matches and older artifacts parse.
 */
export const TeamSeasonMatchSchema = z
  .object({
    matchKey: z.string().min(1),
    season: z.number().int(),
    eventKey: z.string().min(1),
    compLevel: z.enum(["qm", "ef", "qf", "sf", "f"]),
    algorithmId: z.string().min(1),
    algorithmVersion: z.string().min(1),
    predictedWinner: z.enum(["red", "blue"]),
    pRedWin: z.number(),
    predictedRedScore: z.number(),
    predictedBlueScore: z.number(),
    variance: z.number().optional(),
    /**
     * Each alliance's own predictive variance (SPR only). Not `variance` above,
     * which is the red plus blue sum behind the win odds.
     */
    redScoreVarianceOwn: z.number().optional(),
    blueScoreVarianceOwn: z.number().optional(),
    /** See `EventMatchSchema.redMatchBandVariance`. */
    redMatchBandVariance: z.number().optional(),
    blueMatchBandVariance: z.number().optional(),
    redRpPmf: z.array(z.number()).optional(),
    blueRpPmf: z.array(z.number()).optional(),
    // A played match carries all three of these, an unplayed one none. A
    // `.refine()` below enforces it.
    actualWinner: z.enum(["red", "blue", "tie"]).optional(),
    actualRedScore: z.number().optional(),
    actualBlueScore: z.number().optional(),
    /** See `EventMatchSchema.coldStart`. */
    coldStart: z.literal(true).optional(),
    /**
     * TBA's total ranking points for the alliance (`score_breakdown.rp`, win or
     * tie points included). `null` means not derivable: no breakdown, or no `rp`
     * field in it. Never coerce it to 0. TBA reports a real 0 even in
     * eliminations, and that says more than `null`.
     */
    actualRedRp: z.number().int().nullable().optional(),
    actualBlueRp: z.number().int().nullable().optional(),
    /**
     * Predicted chance that red earns each bonus, in the order of the season's
     * `RpRuleModule.bonusNames`. Independent marginals that do not sum to 1, so
     * never treat them as a pmf. Omitted when no RP prediction ran for the match.
     */
    redBonusRp: z.array(z.number().min(0).max(1)).optional(),
    blueBonusRp: z.array(z.number().min(0).max(1)).optional(),
    /**
     * Actual bonus outcomes, same order as `redBonusRp`. Three states:
     *   - absent: older artifact, or no RP rules for the season.
     *   - `null`: not derivable (no breakdown, parse failure, or event type not
     *     RP eligible).
     *   - array: one boolean per bonus.
     * Never turn `null` into all false, which would claim every bonus was missed.
     */
    actualRedBonusRp: z.array(z.boolean()).nullable().optional(),
    actualBlueBonusRp: z.array(z.boolean()).nullable().optional(),
    /** For the Match column label, so the browser need not parse `matchKey`. */
    setNumber: z.number().int().optional(),
    matchNumber: z.number().int().optional(),
    /**
     * Sort key in epoch seconds: actual start time for a played match. Also
     * shown in the Actual column of an unplayed one.
     */
    sortTime: z.number().int().optional(),
    redTeams: z.array(z.string()),
    blueTeams: z.array(z.string()),
    /** See `EventMatchSchema.video`. */
    video: z.string().min(1).optional(),
  })
  .refine((row) => isValidPmf(row.redRpPmf), {
    message: "redRpPmf, when present, must be non-empty and sum to 1 within 1e-9",
    path: ["redRpPmf"],
  })
  .refine((row) => isValidPmf(row.blueRpPmf), {
    message: "blueRpPmf, when present, must be non-empty and sum to 1 within 1e-9",
    path: ["blueRpPmf"],
  })
  .refine(
    (row) => {
      const defined = [row.actualWinner !== undefined, row.actualRedScore !== undefined, row.actualBlueScore !== undefined];
      const definedCount = defined.filter(Boolean).length;
      // All three or none.
      return definedCount === 0 || definedCount === 3;
    },
    {
      message:
        "a played match (any one of actualWinner/actualRedScore/actualBlueScore defined) must carry all three; an unplayed match must carry none of them",
      path: ["actualWinner"],
    }
  )
  .refine(
    (row) => {
      const arrays = [row.redBonusRp, row.blueBonusRp, row.actualRedBonusRp, row.actualBlueBonusRp];
      // Absence, not emptiness, means no data. `null` is allowed.
      return arrays.every((array) => array === undefined || array === null || array.length > 0);
    },
    {
      message:
        "redBonusRp/blueBonusRp/actualRedBonusRp/actualBlueBonusRp, when present as an array, must be non-empty — absence (an omitted key), not emptiness, represents absent data",
      path: ["redBonusRp"],
    }
  )
  .refine(
    (row) => {
      if (row.redBonusRp === undefined || row.blueBonusRp === undefined) return true;
      return row.redBonusRp.length === row.blueBonusRp.length;
    },
    {
      message: "redBonusRp and blueBonusRp, when both present, must have equal length — both alliances share one season's bonus set",
      path: ["redBonusRp"],
    }
  )
  .refine(
    (row) => {
      if (row.actualRedBonusRp === undefined || row.actualRedBonusRp === null) return true;
      if (row.actualBlueBonusRp === undefined || row.actualBlueBonusRp === null) return true;
      return row.actualRedBonusRp.length === row.actualBlueBonusRp.length;
    },
    {
      message:
        "actualRedBonusRp and actualBlueBonusRp, when both present and non-null, must have equal length — both alliances share one season's bonus set",
      path: ["actualRedBonusRp"],
    }
  );

/** One published team-season match row (played or upcoming). */
export type TeamSeasonMatch = z.infer<typeof TeamSeasonMatchSchema>;

// The teams artifact writes each row's `metrics` positionally, because repeated
// key strings cost about a quarter of its gzipped size. Only this row uses it.
//
// `TeamsArtifactWireSchema` validates the wire shape and does not decode: its
// output is what writers put on R2, so decoding there would lose the saving.
// `TeamsArtifactSchema` decodes to the keyed record form for readers. Both
// accept object form rows too.

/**
 * One metric in a teams row, told apart by length:
 *   - `null`: the row has no such metric.
 *   - `[value]`: no spread, no tier.
 *   - `[value, spread]`: a real spread (0 included), no tier.
 *   - `[value, spread | null, tier]`: a boxed tier, `null` when no spread.
 */
const PositionalMetricEntrySchema = z.union([
  z.null(),
  z.tuple([z.number()]),
  z.tuple([z.number(), z.number()]),
  z.tuple([z.number(), z.number().nullable(), z.enum(TEAM_METRIC_TIERS)]),
]);

type PositionalMetricEntry = z.infer<typeof PositionalMetricEntrySchema>;

/**
 * Encodes one metric into its slot. Throws on `percentile`: the encoding has no
 * slot for it, and dropping it silently would lose a published number.
 */
export function encodeTeamMetricEntry(metric: PublishedTeamMetric | undefined): PositionalMetricEntry {
  if (metric === undefined) return null;
  if (metric.percentile !== undefined) {
    throw new Error(
      "encodeTeamMetricEntry: the teams-table positional encoding has no slot for `percentile` — only `tier` is ever published on a teams row (see this function's doc comment)"
    );
  }
  if (metric.tier !== undefined) {
    return [metric.value, metric.spread ?? null, metric.tier];
  }
  if (metric.spread !== undefined) {
    return [metric.value, metric.spread];
  }
  return [metric.value];
}

/** Inverse of `encodeTeamMetricEntry`. */
export function decodeTeamMetricEntry(entry: PositionalMetricEntry): PublishedTeamMetric | undefined {
  if (entry === null) return undefined;
  if (entry.length === 1) return { value: entry[0] };
  if (entry.length === 2) return { value: entry[0], spread: entry[1] };
  const [value, spread, tier] = entry;
  return { value, ...(spread !== null ? { spread } : {}), tier };
}

/** Encodes a metrics record into an array aligned to `metricKeys`. */
export function encodeTeamsRowMetrics(metrics: Readonly<Record<string, PublishedTeamMetric>>, metricKeys: readonly string[]): PositionalMetricEntry[] {
  return metricKeys.map((key) => encodeTeamMetricEntry(metrics[key]));
}

/** Inverse of `encodeTeamsRowMetrics`. An absent metric gets no key at all. */
export function decodeTeamsRowMetrics(entries: readonly PositionalMetricEntry[], metricKeys: readonly string[]): MetricsRecordOut {
  const result: MetricsRecordOut = {};
  metricKeys.forEach((key, index) => {
    const decoded = decodeTeamMetricEntry(entries[index] ?? null);
    if (decoded !== undefined) result[key] = decoded;
  });
  return result;
}

/** The union of metric keys across rows, in first seen order: an artifact's `metricKeys`. */
export function deriveMetricKeyOrder(metricsRecords: readonly Readonly<Record<string, unknown>>[]): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const record of metricsRecords) {
    for (const key of Object.keys(record)) {
      if (!seen.has(key)) {
        seen.add(key);
        ordered.push(key);
      }
    }
  }
  return ordered;
}

/**
 * Only what the teams table needs; the rest belongs on the team page. Does not
 * extend `RecordAndMetricsSchema` because `metrics` may also be positional here.
 */
const TeamsTableRowRawSchema = z.object({
  teamKey: z.string().min(1),
  teamNumber: z.number().int(),
  nickname: z.string(),
  /** Official events only. An offseason only team shows 0 and still gets a row. */
  eventCount: z.number().int().nonnegative(),
  /** Official matches only. */
  matchCount: z.number().int().nonnegative(),
  record: RecordSchema,
  metrics: z.union([MetricsRecordSchema, z.array(PositionalMetricEntrySchema)]),
  /**
   * Home region, inferred by `deriveTeamRegions` (the corpus has no team
   * addresses), so never present it as TBA fact. Absent when it cannot be
   * derived, never `null` or `""`.
   */
  country: z.string().optional(),
  stateProv: z.string().optional(),
  districtKey: z.string().optional(),
});

export const TeamsArtifactWireSchema = AlgorithmScopedPreambleSchema.extend({
  season: z.number().int(),
  /**
   * Set only for a season whose game is not out yet: every rating here is the
   * team's final value from this earlier season, not a rating for `season`.
   */
  ratingsSeason: z.number().int().optional(),
  /**
   * The key order every positional `metrics` array follows. Optional only for
   * object form artifacts; the `.refine()` below requires it otherwise.
   */
  metricKeys: z.array(z.string()).optional(),
  teams: z.array(TeamsTableRowRawSchema),
}).refine(
  (artifact) =>
    artifact.teams.every(
      (row) => !Array.isArray(row.metrics) || (artifact.metricKeys !== undefined && row.metrics.length === artifact.metricKeys.length)
    ),
  {
    message: "a team row with positional (array) metrics requires the artifact's top-level metricKeys list, sized to match that row's array length",
    path: ["metricKeys"],
  }
);

export type TeamsArtifactWire = z.infer<typeof TeamsArtifactWireSchema>;

type TeamsTableRowRaw = z.infer<typeof TeamsTableRowRawSchema>;
type DecodedTeamsTableRow = Omit<TeamsTableRowRaw, "metrics"> & { metrics: MetricsRecordOut };

/** Positional rows always have `metricKeys` (the wire schema refines it). The parameter type is concrete on purpose: a generic one dropped the other row fields from `TeamsArtifact`'s type. */
function decodeTeamsTableRow(row: TeamsTableRowRaw, metricKeys: readonly string[] | undefined): DecodedTeamsTableRow {
  if (!Array.isArray(row.metrics)) return { ...row, metrics: row.metrics };
  return { ...row, metrics: decodeTeamsRowMetrics(row.metrics, metricKeys!) };
}

/**
 * Decodes positional rows and drops `metricKeys`, so object form and positional
 * artifacts with the same data parse to the same value.
 */
export const TeamsArtifactSchema = TeamsArtifactWireSchema.transform(({ metricKeys, ...artifact }) => ({
  ...artifact,
  teams: artifact.teams.map((row) => decodeTeamsTableRow(row, metricKeys)),
}));

export type TeamsArtifact = z.infer<typeof TeamsArtifactSchema>;

/**
 * One metric's tier cuts from the season ranking pool (`buildTierCutsFromPools`):
 * `[rare, epic, legendary]`, evaluated only by `tierFromCuts` in `tierCuts.ts`.
 * `lower: true` means lower is better: compare with `<=` and `cuts` descends.
 */
const SeasonTierCutEntrySchema = z.object({
  cuts: z.tuple([z.number(), z.number(), z.number()]),
  lower: z.literal(true).optional(),
});

export type SeasonTierCutEntry = z.infer<typeof SeasonTierCutEntrySchema>;

/**
 * Metric name to tier cuts. One block per (algorithm, season), and the same
 * object goes on every event and team season artifact.
 *
 * Never has a `sigma` entry: the Sigma percentile ranks a team against its
 * rating neighbours, not the season pool, so a pool cut would paint a wrong
 * tier. The pools never include it.
 */
const SeasonTierCutsSchema = z.record(z.string(), SeasonTierCutEntrySchema);

export type SeasonTierCuts = z.infer<typeof SeasonTierCutsSchema>;

const TeamSeasonEventSchema = z.object({
  eventKey: z.string().min(1),
  eventName: z.string(),
  startDate: z.string(),
  matches: z.array(TeamSeasonMatchSchema),
  /**
   * The team's TBA rank at this event. Absent means none published.
   * `rank`/`totalTeams` come together; the page treats half a pair as absent.
   */
  rank: z.number().int().positive().optional(),
  /** Size of the pool `rank` is drawn from. */
  totalTeams: z.number().int().positive().optional(),
});

/** One rank card (`teamRanks.ts` computes it). `value` is the raw scope value, omitted for `world`; the client formats it. */
const TeamSeasonRankSchema = z.object({
  scope: z.enum(["world", "country", "district", "state"]),
  value: z.string().optional(),
  rank: z.number().int().positive(),
  total: z.number().int().positive(),
});

/** Everything the team page renders, in one object on purpose. Do not split it; the payload budget test polices its size. */
export const TeamSeasonArtifactSchema = AlgorithmScopedPreambleSchema.extend({
  teamKey: z.string().min(1),
  teamNumber: z.number().int(),
  nickname: z.string(),
  season: z.number().int(),
  /**
   * Set only for a season whose game is not out yet: every rating here is the
   * team's final value from this earlier season, not a rating for `season`.
   */
  ratingsSeason: z.number().int().optional(),
  seasonStats: RecordAndMetricsSchema.extend({
    /**
     * Which basis made `metrics` (not `metricHistory`, which is always season
     * final). `last-official-match` matches the Teams list and page header.
     * `season-final` is only for a team with no official play. Optional for older
     * artifacts; `buildTeamSeasonArtifact` always writes it.
     */
    metricsBasis: z.enum(["last-official-match", "season-final"]).optional(),
  }),
  events: z.array(TeamSeasonEventSchema),
  /** One row per match, for the team page's plot. */
  metricHistory: z.array(MetricHistoryRowSchema),
  /** Robot photo from TBA media: the preferred one, else the first. Never the avatar. Many teams have none. */
  robotImageUrl: z.string().url().optional(),
  /** Seasons the team competed in, for the year dropdown. When absent the client offers every year rather than narrowing wrongly. */
  activeYears: z.array(z.number().int()).optional(),
  /** At most one card per scope, in world, country, district, state order. Absent renders no cards. */
  ranks: z.array(TeamSeasonRankSchema).max(4).optional(),
  /**
   * The same tier cuts the event artifacts carry (`SeasonTierCutsSchema`). The
   * team page uses them to tier live rows that have a value but no percentile.
   *
   * It must be declared here: the live tick's write runs `schema.parse`, which
   * strips unknown keys. A malformed block becomes absent instead of failing
   * the whole parse.
   */
  tierCuts: SeasonTierCutsSchema.optional().catch(undefined),
});

export type TeamSeasonArtifact = z.infer<typeof TeamSeasonArtifactSchema>;

const EventsListRowSchema = z.object({
  eventKey: z.string().min(1),
  name: z.string(),
  eventType: z.number().int(),
  isOffseason: z.boolean(),
  startDate: z.string(),
  /** The FRC competition week; `null` when it cannot be derived. */
  week: z.number().int().nullable(),
  teamCount: z.number().int().nonnegative(),
  matchCount: z.number().int().nonnegative(),
  /** With `matchCount`, shows an event in progress. */
  playedMatchCount: z.number().int().nonnegative(),
  /** TBA's `country`; `null` means none recorded. */
  country: z.string().nullable(),
  /** TBA's `state_prov`; `null` means none recorded. */
  stateProv: z.string().nullable(),
  /** TBA's district abbreviation; `null` means not a district event. */
  districtKey: z.string().nullable(),
});

export const EventsArtifactSchema = AlgorithmScopedPreambleSchema.extend({
  season: z.number().int(),
  events: z.array(EventsListRowSchema),
});

export type EventsArtifact = z.infer<typeof EventsArtifactSchema>;

/**
 * One playoff alliance.
 *
 * `allianceNumber` is TBA's 1 based seed, explicit so it survives reordering.
 * `name` is omitted when TBA sends none; some events have none.
 * `picks` is TBA's order: captain first, and a fourth entry is the backup
 * robot. Never cut it to three: the backup is left out of combined columns but
 * was still on the alliance.
 * `record` is the playoff record from TBA's `status`, absent before playoffs or
 * for a bracket type not modelled.
 */
const EventAllianceSchema = z.object({
  allianceNumber: z.number().int().positive(),
  name: z.string().min(1).optional(),
  picks: z.array(z.string().min(1)).min(1),
  record: RecordSchema.optional(),
});

/**
 * One event page.
 *
 * `teams` is required, so a missing table fails loudly instead of looking like
 * an event with no teams.
 *
 * `name`/`startDate` absent means an older artifact. For `location`/`week`,
 * `null` means TBA has none. `location` comes from `composeEventLocation`, so it
 * matches the Events list. `alliances` absent or empty both mean no selection
 * was held or published.
 */
export const EventArtifactSchema = AlgorithmScopedPreambleSchema.extend({
  eventKey: z.string().min(1),
  season: z.number().int(),
  /**
   * Set only for a season whose game is not out yet: every rating here is the
   * team's final value from this earlier season, not a rating for `season`.
   */
  ratingsSeason: z.number().int().optional(),
  name: z.string().min(1).optional(),
  startDate: z.string().min(1).optional(),
  location: z.string().min(1).nullable().optional(),
  week: z.number().int().nullable().optional(),
  /**
   * TBA's `event_type`. The live tick reads it back for the RP eligibility gate
   * when its own event detail fetch fails. It never writes its `-1` sentinel.
   */
  eventType: z.number().int().optional(),
  matches: z.array(EventMatchSchema),
  upcoming: z.array(EventUpcomingMatchSchema),
  teams: z.array(EventTeamSchema),
  alliances: z.array(EventAllianceSchema).optional(),
  /**
   * Alliance members who never played at this event. Kept out of `teams`
   * because that is the standings pool. Only the Alliances tab reads it, after
   * `teams` misses. A pick with no metrics gets no row. Omitted when empty. The
   * live tick carries it forward unchanged.
   */
  allianceTeams: z.array(EventTeamSchema).optional(),
  /**
   * The season's win and tie ranking points (`RpRuleModule`). With the
   * `matchOutcomePmf` order: red gets `[win, tie, 0]`, blue `[0, tie, win]`.
   * Published so the browser needs no season table.
   */
  rpOutcomeRp: z.object({ win: z.number(), tie: z.number() }).optional(),
  /**
   * Same block as `TeamSeasonArtifactSchema.tierCuts`, for live rows that have
   * a value but no percentile. Must be declared, or the live tick's
   * `schema.parse` strips it. A malformed block becomes absent.
   */
  tierCuts: SeasonTierCutsSchema.optional().catch(undefined),
  /**
   * Present only when the live tick counted `rank`/`record`/`rp` itself
   * (`liveStandings.ts`). Absent means TBA's official standings. A counted order
   * can differ from TBA's on ties, surrogates or disqualifications, so the
   * Insights tab says so. `ranked: false` means only records were counted,
   * because ranking point data had a gap. Declared so `schema.parse` keeps it.
   */
  standings: z.object({ source: z.literal("tick-counted"), ranked: z.boolean() }).optional().catch(undefined),
});

export type EventArtifact = z.infer<typeof EventArtifactSchema>;

/** The `standings` marker a live tick stamps when it counted the standings itself — see `EventArtifactSchema.standings`. */
export type EventStandingsMarker = NonNullable<EventArtifact["standings"]>;

/** One algorithm's identity on the Compare page. */
const CompareAlgorithmSchema = z.object({
  id: z.string().min(1),
  version: z.string().min(1),
  codeVersion: z.string().min(1),
  paramSetName: z.string().min(1),
});

const CompareCalibrationBinSchema = z.object({
  binStart: z.number(),
  binEnd: z.number(),
  meanPredicted: z.number().nullable(),
  observedFrequency: z.number().nullable(),
  count: z.number().int().nonnegative(),
});

const CompareExclusionCountsSchema = z.object({
  offseason: z.number().int().nonnegative(),
  surrogateAffected: z.number().int().nonnegative(),
  missingResult: z.number().int().nonnegative(),
  quarantined: z.number().int().nonnegative(),
  /**
   * See `ExclusionCounts.coldStart` in `score.ts`. Optional for older
   * artifacts: absent is not zero.
   */
  coldStart: z.number().int().nonnegative().optional(),
});

/** One bonus's calibration. A bonus with no observations is omitted, not written as NaN. */
const CompareRpBonusSchema = z.object({
  name: z.string().min(1),
  count: z.number().int().nonnegative(),
  meanPredicted: z.number(),
  observedFrequency: z.number(),
  brierScore: z.number(),
});

/** Total ranking points: the pmf scored by ranked probability score, per alliance side. Omitted when `count` is 0. */
const CompareRpTotalSchema = z.object({
  count: z.number().int().nonnegative(),
  rankedProbabilityScore: z.number(),
  meanPredictedRp: z.number(),
  meanActualRp: z.number(),
  excludedNullActual: z.number().int().nonnegative(),
  excludedOutOfSupport: z.number().int().nonnegative(),
});

/** `matchOutcomePmf` scored by a three outcome Brier (0 best, 2 worst, not comparable to the win Brier). Omitted when `count` is 0. */
const CompareRpOutcomeSchema = z.object({
  count: z.number().int().nonnegative(),
  brierScore: z.number(),
  meanPredictedTie: z.number(),
  observedTieRate: z.number(),
});

const CompareRpCalibrationSchema = z.object({
  scoredCount: z.number().int().nonnegative(),
  bonuses: z.array(CompareRpBonusSchema),
  totalRp: CompareRpTotalSchema.optional(),
  outcome: CompareRpOutcomeSchema.optional(),
});

/**
 * The RP scorecard, one per (season, algorithm). No pooled reliability bins:
 * they broke the size budget and no page read them. `publish.ts` has its own
 * copy of this schema; both are tested against the same fixture.
 */
export type CompareRpCalibration = z.infer<typeof CompareRpCalibrationSchema>;

/** One algorithm's figures for one season and comp level view. Raw numbers only. */
const CompareSliceSchema = z.object({
  algorithmId: z.string().min(1),
  season: z.number().int(),
  headlineEligible: z.boolean(),
  compLevelView: z.enum(["qualification", "elimination", "combined"]),
  brierScore: z.number().nullable(),
  winnerAccuracy: z.number().nullable(),
  scoredCount: z.number().int().nonnegative(),
  tieCount: z.number().int().nonnegative(),
  noCallCount: z.number().int().nonnegative(),
  exclusionCounts: CompareExclusionCountsSchema,
  candidateCount: z.number().int().nonnegative(),
  calibrationBins: z.array(CompareCalibrationBinSchema),
  /**
   * Only on `qualification` slices, since only qualification matches have bonus
   * ranking points. Optional for older artifacts: render absent, never zero.
   */
  rpCalibration: CompareRpCalibrationSchema.optional(),
});

/** The head to head page. Not algorithm scoped, unlike the others: `algorithms` lists what it covers. */
export const CompareArtifactSchema = PagePreambleSchema.extend({
  algorithms: z.array(CompareAlgorithmSchema).min(1),
  slices: z.array(CompareSliceSchema),
});

export type CompareArtifact = z.infer<typeof CompareArtifactSchema>;

// Districts: v1/districts/{year}.json and v1/district/{districtKey}.json

/**
 * District keys are deliberately not `PageKind`s. `PageKind` drives the Worker's
 * exhaustive `SCHEMA_BY_PAGE` and the per season size budget. The Worker writes
 * district files through `writeDistrictArtifactObject`, which takes the schema
 * directly.
 */
export function districtsIndexKey(year: number): string {
  return `v1/districts/${year}.json`;
}

/** `districtKey` is TBA's year prefixed key (`"2026fnc"`), not the bare abbreviation in `events.district_key`. */
export function districtDetailKey(districtKey: string): string {
  return `v1/district/${districtKey}.json`;
}

/**
 * One team's lock verdict (`locks.ts`). `lockedAward`: an award already gives a
 * slot. `prequalified`: a FIRST Championship pre-qualification, champ lock only.
 */
const DistrictLockVerdictSchema = z.object({
  status: z.enum(["locked", "lockedAward", "prequalified", "eliminated", "contending", "unknown"]),
  pointsToLock: z.number().int().nonnegative().nullable(),
  threatCount: z.number().int().nonnegative(),
  /** Points at the last qualifying rank; `null` when slots are not published. */
  cutLinePoints: z.number().nullable(),
  /** Set for a district year the points and award slot model does not apply to (see `specialAllocationNote`); else `null`. */
  allocationNote: z.string().nullable(),
});

/** A districts index row. Slot counts are `null` when TBA publishes none, never guessed. */
const DistrictsIndexRowSchema = z.object({
  districtKey: z.string().min(1),
  abbreviation: z.string().min(1),
  displayName: z.string().min(1),
  dcmpSlots: z.number().int().nonnegative().nullable(),
  cmpSlots: z.number().int().nonnegative().nullable(),
  teamCount: z.number().int().nonnegative(),
  eventCount: z.number().int().nonnegative(),
});

/** `v1/districts/{year}.json`, for the district picker. District points do not depend on an algorithm. */
export const DistrictsIndexArtifactSchema = PagePreambleSchema.extend({
  year: z.number().int(),
  districts: z.array(DistrictsIndexRowSchema),
});

export type DistrictsIndexArtifact = z.infer<typeof DistrictsIndexArtifactSchema>;

/**
 * How far one event has run, as seen by the producer. The whole object is absent
 * when it did not observe the event. `qualMatchesTotal` is `null` before TBA
 * publishes a schedule; 0 would claim an empty one. No rule links the booleans:
 * real events can have playoffs and no published alliances, and rejecting that
 * would block a live write.
 */
export const DistrictEventStateSchema = z
  .object({
    /** Qualification matches actually played. */
    qualMatchesPlayed: z.number().int().nonnegative(),
    /** Full qualification schedule length. */
    qualMatchesTotal: z.number().int().nonnegative().nullable(),
    alliancesPicked: z.boolean(),
    playoffsDone: z.boolean(),
    awardsPosted: z.boolean(),
  })
  .refine((state) => state.qualMatchesTotal === null || state.qualMatchesPlayed <= state.qualMatchesTotal, {
    message: "qualMatchesPlayed must not exceed a non-null qualMatchesTotal",
    path: ["qualMatchesPlayed"],
  });

export type DistrictEventState = z.infer<typeof DistrictEventStateSchema>;

/** One team's points at one event, per component, as TBA reports them. */
const DistrictTeamEventPointsSchema = z.object({
  eventKey: z.string().min(1),
  eventName: z.string(),
  week: z.number().int().nullable(),
  tier: z.enum(["district", "dcmp"]),
  qual: z.number(),
  alliance: z.number(),
  elim: z.number(),
  award: z.number(),
  total: z.number(),
  /** Absent on older artifacts. */
  state: DistrictEventStateSchema.optional(),
});

/** An event still ahead of a team, with the most points it can give (`pointModel.ts`). */
const DistrictTeamRemainingEventSchema = z.object({
  eventKey: z.string().min(1),
  eventName: z.string(),
  week: z.number().int().nullable(),
  tier: z.enum(["district", "dcmp"]),
  maxPoints: z.number(),
  /** Also here because an event in progress with no points reported yet lives in this list. */
  state: DistrictEventStateSchema.optional(),
});

/**
 * One award that matters for district or champ qualification
 * (`qualification.ts`). Its tier comes from the entry with the same `eventKey`
 * in `eventPoints`/`remainingEvents`.
 */
const DistrictQualifyingAwardSchema = z.object({
  eventKey: z.string().min(1),
  awardType: z.number().int(),
  label: z.string().min(1),
  awardOnly: z.boolean(),
});

/**
 * A pmf over district points: `p[i]` is the chance of exactly `o + i` points.
 * Producers must use `roundPmf`, which renormalizes; rounding entry by entry
 * breaks the sum check. The 256 cap is above any real total (at most 249) and
 * stops an artifact from blowing up in size.
 */
export const DistrictPointPmfSchema = z
  .object({
    /** The point value `p[0]` refers to. */
    o: z.number().int().nonnegative(),
    /** `p[i]` is the probability of exactly `o + i` points. */
    p: z.array(z.number().finite().min(0).max(1)).min(1).max(256),
  })
  .refine((pmf) => isValidPmf(pmf.p), {
    message: "p must be non-empty and sum to 1 within 1e-9 — pass producer values through roundPmf, which renormalizes",
    path: ["p"],
  });

export type DistrictPointPmf = z.infer<typeof DistrictPointPmfSchema>;

/**
 * Decoration count buckets (`decorationBucket`), in wire order.
 * `awardBaseRates.ts` spells them differently, so map its keys at the publish
 * boundary.
 */
export const DISTRICT_AWARD_BUCKETS = ["none", "oneOrTwo", "threeOrMore"] as const;

export type DistrictAwardBucket = (typeof DISTRICT_AWARD_BUCKETS)[number];

/**
 * Retired: kept only so older artifacts parse. Award point odds for one
 * (bucket, rookie) cell.
 */
const DistrictAwardBaseRateRowSchema = z.object({
  bucket: z.enum(DISTRICT_AWARD_BUCKETS),
  rookie: z.boolean(),
  /** Observations behind this cell. */
  n: z.number().int().positive(),
  /** `o` must be 0, so "no award points" is index 0. */
  points: DistrictPointPmfSchema,
});

/** Retired: kept only so older artifacts parse. */
const DistrictAwardBaseRatesSchema = z
  .object({
    season: z.number().int(),
    /** Strictly before `season`, so the table cannot leak the season it scores. */
    measuredThroughSeason: z.number().int(),
    /** The script that produced the numbers. */
    script: z.string().min(1),
    rows: z.array(DistrictAwardBaseRateRowSchema).min(1),
  })
  .refine((table) => table.measuredThroughSeason < table.season, {
    message: "measuredThroughSeason must be strictly less than season — a table measured through its own season has leaked",
    path: ["measuredThroughSeason"],
  })
  .refine((table) => new Set(table.rows.map((row) => `${row.bucket}:${String(row.rookie)}`)).size === table.rows.length, {
    message: "rows must be unique by (bucket, rookie) — two rows for one cell leave a reader no rule for which to use",
    path: ["rows"],
  })
  .refine((table) => table.rows.every((row) => row.points.o === 0), {
    message: "every row's points.o must be 0 — the chance of NO award points has to be addressable at index 0",
    path: ["rows"],
  });

/**
 * One team's inputs for the award slate (`awardSlate.ts`); the browser has no
 * corpus.
 *
 * `priorJudgedAwards` is the decoration count: distinct `(season, event, type)`
 * wins of the point paying team award types, at any event, in all seasons
 * before this one. Individual awards do not count.
 * `priorImpactWins` is distinct `(season, event)` Impact wins before this
 * season.
 *
 * Both optional for older artifacts. If any team in a field lacks either,
 * `awardSlate.ts` prices everyone at lift 1. Without `awardModelVersion`, the
 * count is the old model's and does not fit the current tables.
 */
const DistrictAwardProfileSchema = z.object({
  bucket: z.enum(DISTRICT_AWARD_BUCKETS),
  rookie: z.boolean(),
  /** Decoration count, the class key of every slot and the source of `bucket`. */
  priorJudgedAwards: z.number().int().nonnegative().optional(),
  /** Prior Impact wins, the Impact class's first key. */
  priorImpactWins: z.number().int().nonnegative().optional(),
});

/** One position's win rate in an ordering table. */
const DistrictAwardOrderingPositionSchema = z.object({
  /** 1 is the head of the ordering. */
  position: z.number().int().positive(),
  /** Observations behind this rate. */
  n: z.number().int().positive(),
  p: z.number().finite().min(0).max(1),
});

/** Everything past the last published position, pooled. */
const DistrictAwardOrderingTailSchema = z.object({
  n: z.number().int().positive(),
  p: z.number().finite().min(0).max(1),
});

/** Retired: kept only so older artifacts parse. */
const DistrictAwardOrderingTablesSchema = z
  .object({
    season: z.number().int(),
    /** Strictly before `season`. */
    measuredThroughSeason: z.number().int(),
    /** The script that produced the numbers. */
    script: z.string().min(1),
    /** By Impact ordering position. An unscored position is absent, never zeroed. */
    impact: z.array(DistrictAwardOrderingPositionSchema),
    impactTail: DistrictAwardOrderingTailSchema,
    /** By position among the event's rookies. */
    rookieAllStar: z.array(DistrictAwardOrderingPositionSchema),
    rookieAllStarTail: DistrictAwardOrderingTailSchema,
    /** Award point table without the Impact and Rookie All Star mass. */
    residual: z.array(DistrictAwardBaseRateRowSchema).min(1),
  })
  .refine((table) => table.measuredThroughSeason < table.season, {
    message: "measuredThroughSeason must be strictly less than season — a table measured through its own season has leaked",
    path: ["measuredThroughSeason"],
  })
  .refine(
    (table) =>
      new Set(table.impact.map((row) => row.position)).size === table.impact.length &&
      new Set(table.rookieAllStar.map((row) => row.position)).size === table.rookieAllStar.length,
    {
      message: "positions must be unique within each ordering — two rows for one position leave a reader no rule for which to use",
      path: ["impact"],
    }
  )
  .refine((table) => new Set(table.residual.map((row) => `${row.bucket}:${String(row.rookie)}`)).size === table.residual.length, {
    message: "residual rows must be unique by (bucket, rookie)",
    path: ["residual"],
  })
  .refine((table) => table.residual.every((row) => row.points.o === 0), {
    message: "every residual row's points.o must be 0 — the chance of NO residual award points has to be addressable at index 0",
    path: ["residual"],
  });

/** One team's district standing, points, awards and both lock verdicts. */
const DistrictTeamSchema = z.object({
  teamKey: z.string().min(1),
  teamNumber: z.number().int().optional(),
  nickname: z.string().optional(),
  rank: z.number().int().positive(),
  pointTotal: z.number(),
  rookieBonus: z.number(),
  adjustments: z.number(),
  eventPoints: z.array(DistrictTeamEventPointsSchema),
  remainingEvents: z.array(DistrictTeamRemainingEventSchema),
  maxRemainingDistrict: z.number(),
  maxRemainingChamp: z.number(),
  /** Every held award relevant to qualification, at district and DCMP events. */
  qualifyingAwards: z.array(DistrictQualifyingAwardSchema),
  districtLock: DistrictLockVerdictSchema,
  champLock: DistrictLockVerdictSchema,
  /** Absent on older artifacts, or when rookie status is unknown. */
  awardProfile: DistrictAwardProfileSchema.optional(),
});

/** The Insights tab's summary. */
const DistrictInsightsSchema = z.object({
  teamCount: z.number().int().nonnegative(),
  eventCount: z.number().int().nonnegative(),
  dcmpCutLinePoints: z.number().nullable(),
  cmpCutLinePoints: z.number().nullable(),
  districtLockedCount: z.number().int().nonnegative(),
  districtEliminatedCount: z.number().int().nonnegative(),
  champLockedCount: z.number().int().nonnegative(),
  champEliminatedCount: z.number().int().nonnegative(),
});

/** `v1/district/{districtKey}.json`. Not algorithm scoped. */
export const DistrictArtifactSchema = PagePreambleSchema.extend({
  districtKey: z.string().min(1),
  year: z.number().int(),
  abbreviation: z.string().min(1),
  displayName: z.string().min(1),
  dcmpSlots: z.number().int().nonnegative().nullable(),
  cmpSlots: z.number().int().nonnegative().nullable(),
  teams: z.array(DistrictTeamSchema),
  insights: DistrictInsightsSchema,
  /** Retired. Optional only so older artifacts parse. */
  awardBaseRates: DistrictAwardBaseRatesSchema.optional(),
  /** Retired. Optional only so older artifacts parse. */
  awardOrderingTables: DistrictAwardOrderingTablesSchema.optional(),
  /**
   * The award model behind the `awardProfile` counts
   * (`DISTRICT_AWARD_MODEL_VERSION`), written with them. Absent means the counts
   * come from the old model.
   */
  awardModelVersion: z.string().min(1).optional(),
  /**
   * Events that have a `districtPreSimKey` sidecar in this generation. Fetch
   * only those, so a 404 is never control flow. `applyDistrictRankings` drops an
   * event once any team has points there, since its baked odds are stale.
   */
  bakedEvents: z.array(z.string().min(1)).optional(),
});

export type DistrictArtifact = z.infer<typeof DistrictArtifactSchema>;

/** A district before its game is out: who is in it and where they play. No points. */
export function districtRosterKey(districtKey: string): string {
  return `v1/district-roster/${districtKey}.json`;
}

const DistrictRosterEventSchema = z.object({
  eventKey: z.string().min(1),
  name: z.string(),
  startDate: z.string(),
  week: z.number().int().nullable(),
  tier: z.enum(["district", "dcmp"]),
});

const DistrictRosterTeamSchema = z.object({
  teamKey: z.string().min(1),
  teamNumber: z.number().int(),
  nickname: z.string(),
  /** This district's events the team is signed up for, in date order. */
  eventKeys: z.array(z.string().min(1)),
  /** Total from `ratingsSeason`, by algorithm id. A team with none (a rookie) has no entry. */
  ratings: z.record(z.string(), TeamMetricSchema),
});

/** `v1/district-roster/{districtKey}.json`. Not algorithm scoped. */
export const DistrictRosterArtifactSchema = PagePreambleSchema.extend({
  districtKey: z.string().min(1),
  year: z.number().int(),
  abbreviation: z.string().min(1),
  displayName: z.string().min(1),
  /** `null` when TBA publishes none, never guessed. */
  dcmpSlots: z.number().int().nonnegative().nullable(),
  cmpSlots: z.number().int().nonnegative().nullable(),
  /** The season `ratings` come from. Absent when no ratings were available. */
  ratingsSeason: z.number().int().optional(),
  events: z.array(DistrictRosterEventSchema),
  teams: z.array(DistrictRosterTeamSchema),
});

export type DistrictRosterArtifact = z.infer<typeof DistrictRosterArtifactSchema>;

/**
 * One sidecar per unstarted district event, so page bytes scale with events
 * still ahead. Not a `PageKind`: the Worker must not be able to rewrite it, and
 * its size ceiling is `DISTRICT_PRESIM_MAX_BYTES`. The one spelling of the key,
 * for writer and reader.
 */
export function districtPreSimKey(params: { districtKey: string; eventKey: string }): string {
  return `v1/district-presim/${params.districtKey}/${params.eventKey}.json`;
}

/** One team's five point pmfs for one unstarted event. */
const DistrictPreSimRowSchema = z.object({
  /** Position in the artifact's `roster`. */
  t: z.number().int().nonnegative(),
  qual: DistrictPointPmfSchema,
  alliance: DistrictPointPmfSchema,
  elim: DistrictPointPmfSchema,
  award: DistrictPointPmfSchema,
  total: DistrictPointPmfSchema,
});

/**
 * Baked point distributions for one unstarted district event, so the browser
 * paints it without simulating. Not algorithm scoped.
 */
export const DistrictPreSimArtifactSchema = PagePreambleSchema.extend({
  districtKey: z.string().min(1),
  eventKey: z.string().min(1),
  year: z.number().int(),
  /**
   * Provenance, so a reader can reproduce the numbers. Optional for older
   * artifacts.
   */
  algorithmId: z.string().min(1).optional(),
  algorithmVersion: z.string().min(1).optional(),
  /** `"current-state"` for a bake: an unstarted event's pre-event state is the current one. */
  pricedFrom: z.enum(["pre-event-walk-forward", "current-state"]).optional(),
  /** Pooled draw count behind every pmf in `rows`. */
  draws: z.number().int().positive().optional(),
  /** Index space for `t`. Sorted and unique. */
  roster: z.array(z.string().min(1)).min(1),
  rows: z.array(DistrictPreSimRowSchema),
})
  .refine((artifact) => new Set(artifact.roster).size === artifact.roster.length, {
    message: "roster must not contain duplicate team keys — the client indexes baked rows by team key",
    path: ["roster"],
  })
  .refine((artifact) => artifact.roster.every((key, index) => index === 0 || artifact.roster[index - 1]! < key), {
    message: "roster must be sorted ascending — the builder sorts so republishes are byte-stable regardless of row order",
    path: ["roster"],
  })
  .refine((artifact) => artifact.rows.every((row) => row.t < artifact.roster.length), {
    message: "every row's t must index into roster",
    path: ["rows"],
  });

export type DistrictPreSimArtifact = z.infer<typeof DistrictPreSimArtifactSchema>;

// Pre-schedule rank simulation sidecar: v1/presim/{eventKey}/{algorithmId}@{version}.json

/**
 * Not a `PageKind`: the Worker never simulates, so it must not be able to
 * clobber a sidecar, and the file stays out of the page size budget. Loaded
 * lazily so the event page does not grow. The one spelling of the key, for
 * writer and reader.
 */
export function preScheduleKey(params: { eventKey: string; algorithmId: string; version: string }): string {
  assertVersionShape(params.algorithmId, params.version);
  return `v1/presim/${params.eventKey}/${params.algorithmId}@${params.version}.json`;
}

// As-of state: v1/asof/, v1/asof-log/, v1/asof-season/, v1/asof-start/

/**
 * The as-of keys (shapes and reducer in `asOfState.ts`): an index and a log per
 * event, a season object and a season start object per season. Not `PageKind`s,
 * so the page writer cannot address them; ceilings are
 * `AS_OF_BUDGET_MAX_BYTES`. One spelling per key.
 */
export function asOfIndexKey(params: { eventKey: string; algorithmId: string; version: string }): string {
  assertVersionShape(params.algorithmId, params.version);
  return `v1/asof/${params.eventKey}/${params.algorithmId}@${params.version}.json`;
}

/** The event's log: one row per folded match, full precision. */
export function asOfLogKey(params: { eventKey: string; algorithmId: string; version: string }): string {
  assertVersionShape(params.algorithmId, params.version);
  return `v1/asof-log/${params.eventKey}/${params.algorithmId}@${params.version}.json`;
}

/** The league row before the first fold and every team's tail. */
export function asOfSeasonKey(params: { season: number; algorithmId: string; version: string }): string {
  assertVersionShape(params.algorithmId, params.version);
  return `v1/asof-season/${params.season}/${params.algorithmId}@${params.version}.json`;
}

/** Every carried team's tuple before the season's first fold. Offline publisher only. */
export function asOfStartKey(params: { season: number; algorithmId: string; version: string }): string {
  assertVersionShape(params.algorithmId, params.version);
  return `v1/asof-start/${params.season}/${params.algorithmId}@${params.version}.json`;
}

/** One synthetic qualification match. Teams are indices into `roster`. */
const PreScheduleMatchSchema = z.object({
  /** Red alliance, three roster indices. */
  r: z.array(z.number().int()).length(3),
  /** Blue alliance. */
  b: z.array(z.number().int()).length(3),
  /** Red ranking point pmf, as `EventMatchSchema.redRpPmf`. Required: an algorithm without RP gets no sidecar. */
  rp: z.array(z.number()),
  /** Blue's counterpart. */
  bp: z.array(z.number()),
});

/** Fields shared by the builder shape and the published shape. `baked` is the default rank distribution drawn on first paint. */
const PreScheduleArtifactBaseSchema = AlgorithmScopedPreambleSchema.extend({
  eventKey: z.string().min(1),
  season: z.number().int(),
  /** Pre-event walk-forward state when the event's schedule has landed, else current state. */
  pricedFrom: z.enum(["pre-event-walk-forward", "current-state"]),
  matchesPerTeam: z.number().int().positive(),
  /** Index space for `r`/`b` and the histograms. Sorted, so republishes are byte stable. */
  roster: z.array(z.string().min(1)).min(1),
  baked: z.object({
    /** `scheduleCount * drawsPerSchedule`; every histogram sums to this. */
    draws: z.number().int().positive(),
    /** Per roster team, in roster order: index `rank - 1` counts draws finishing at that rank. */
    histograms: z.array(z.array(z.number().int())).min(1),
  }),
});

type PreScheduleBaseShape = { roster: readonly string[]; baked: { draws: number; histograms: readonly number[][] } };

/** A duplicate key would collapse in the client's roster keyed `Map`, and every histogram would then fail `rankRows.ts`'s length check. */
function hasNoDuplicateRosterKeys(artifact: PreScheduleBaseShape): boolean {
  return new Set(artifact.roster).size === artifact.roster.length;
}
const DUPLICATE_ROSTER_KEYS_MESSAGE =
  "`roster` must not contain duplicate team keys — the client indexes baked histograms by team key";

/** One histogram per roster team. */
function hasOneHistogramPerRosterTeam(artifact: PreScheduleBaseShape): boolean {
  return artifact.baked.histograms.length === artifact.roster.length;
}
const HISTOGRAM_COUNT_MESSAGE =
  "`baked.histograms` must carry exactly one histogram per roster team (histograms.length === roster.length)";

/** Right length and sum, which keeps `MalformedRankHistogramError` out of front of a visitor. */
function everyHistogramMatchesLengthAndSum(artifact: PreScheduleBaseShape): boolean {
  return artifact.baked.histograms.every(
    (histogram) =>
      histogram.length === artifact.roster.length &&
      histogram.reduce((total, count) => total + count, 0) === artifact.baked.draws
  );
}
const HISTOGRAM_LENGTH_AND_SUM_MESSAGE =
  "every baked histogram must have length roster.length and sum exactly to baked.draws — the guarantee that makes rankRows.ts's MalformedRankHistogramError unreachable";

/**
 * The builder's in memory shape, with the priced `schedules`. It is never what
 * reaches R2. The client relies on these checks and does not repeat them.
 */
export const PreScheduleArtifactSchema = PreScheduleArtifactBaseSchema.extend({
  schedules: z
    .array(
      z.object({
        /** Reproduces this schedule's team to slot shuffle. */
        seed: z.number().int(),
        matches: z.array(PreScheduleMatchSchema).min(1),
      })
    )
    .min(1),
})
  .refine(
    (artifact) =>
      artifact.schedules.every((schedule) => schedule.matches.every((match) => isValidPmf(match.rp) && isValidPmf(match.bp))),
    { message: "every `rp` and `bp` must be a valid pmf (non-empty, sums to 1 within the shared 1e-9 tolerance)" }
  )
  .refine(
    (artifact) =>
      artifact.schedules.every((schedule) =>
        schedule.matches.every((match) =>
          [...match.r, ...match.b].every((index) => index >= 0 && index < artifact.roster.length)
        )
      ),
    { message: "every roster index in every `r`/`b` must lie in [0, roster.length)" }
  )
  .refine(hasNoDuplicateRosterKeys, { message: DUPLICATE_ROSTER_KEYS_MESSAGE })
  .refine(hasOneHistogramPerRosterTeam, { message: HISTOGRAM_COUNT_MESSAGE })
  .refine(everyHistogramMatchesLengthAndSum, { message: HISTOGRAM_LENGTH_AND_SUM_MESSAGE });

export type PreScheduleArtifact = z.infer<typeof PreScheduleArtifactSchema>;

/**
 * What goes to R2 and what the web app parses. The priced `schedules` are left
 * out because readers only need `baked`. Older objects carry `schedules` and no
 * `scheduleCount`, so both are optional, one is required, and the transform
 * returns a single shape. Only the length of a legacy `schedules` is read.
 */
export const PublishedPreScheduleArtifactSchema = PreScheduleArtifactBaseSchema.extend({
  scheduleCount: z.number().int().positive().optional(),
  /** Legacy, read only for its length. */
  schedules: z.array(z.unknown()).optional(),
})
  .refine(hasNoDuplicateRosterKeys, { message: DUPLICATE_ROSTER_KEYS_MESSAGE })
  .refine(hasOneHistogramPerRosterTeam, { message: HISTOGRAM_COUNT_MESSAGE })
  .refine(everyHistogramMatchesLengthAndSum, { message: HISTOGRAM_LENGTH_AND_SUM_MESSAGE })
  .refine(
    (artifact) => {
      const count = artifact.scheduleCount ?? artifact.schedules?.length;
      return typeof count === "number" && count > 0;
    },
    { message: "a published pre-schedule sidecar must carry either `scheduleCount` or a non-empty legacy `schedules` block" }
  )
  .transform(({ schedules, scheduleCount, ...artifact }) => ({
    ...artifact,
    // The refinement above guarantees one of the two.
    scheduleCount: scheduleCount ?? schedules!.length,
  }));

export type PublishedPreScheduleArtifact = z.infer<typeof PublishedPreScheduleArtifactSchema>;

// EPA vs Statbotics comparison: v1/methodology/epa-vs-statbotics.json

/**
 * Not a `PageKind`: published by hand (the Worker never writes it), and it spans
 * seasons, so the per season size budget does not apply. The one spelling of the
 * key, for writer and reader.
 */
export function epaComparisonKey(): string {
  return "v1/methodology/epa-vs-statbotics.json";
}

/**
 * How closely our EPA agrees with Statbotics' for one season. `basis` says what
 * is compared: each team's total as of its last official match, which is what
 * the site shows. A season final total can differ a lot for offseason teams.
 */
const EpaComparisonAgreementRowSchema = z.object({
  season: z.number().int(),
  basis: z.literal("last-official-match"),
  joinedCount: z.number().int().nonnegative(),
  ordinaryLeastSquaresSlope: z.number(),
  pearson: z.number(),
  meanAbsoluteDifference: z.number(),
});

/** One season's winner prediction figures, ours beside Statbotics' published ones. */
const EpaComparisonHeadToHeadRowSchema = z.object({
  season: z.number().int(),
  ourWinnerAccuracy: z.number().nullable(),
  ourBrierScore: z.number().nullable(),
  scoredCount: z.number().int().nonnegative(),
  statboticsWinnerAccuracy: z.number(),
  statboticsBrierScore: z.number().nullable(),
  statboticsCapturedAt: z.string().min(1),
  statboticsFetched: z.boolean(),
});

/**
 * The EPA vs Statbotics page's artifact. `measuredAt` is when the harness run
 * was measured (`computedAt` is the publish time), `epaVersion` guards against
 * mixing model versions, and `minMatches` is the filter behind `agreement`.
 */
export const EpaComparisonArtifactSchema = PagePreambleSchema.extend({
  measuredAt: z.string().min(1),
  epaVersion: z.string().min(1),
  minMatches: z.number().int().positive(),
  agreement: z.array(EpaComparisonAgreementRowSchema),
  headToHead: z.array(EpaComparisonHeadToHeadRowSchema),
});

export type EpaComparisonArtifact = z.infer<typeof EpaComparisonArtifactSchema>;
