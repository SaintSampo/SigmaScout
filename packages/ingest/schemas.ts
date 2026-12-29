/**
 * Zod schemas for TBA v3 responses, parsed at the fetch boundary. TBA drift
 * must fail loudly, never be coerced to a default. `.nullable()` on a whole
 * response is needed: TBA answers 200 with `null` when there is nothing.
 */
import { z } from "zod";

/** `GET /status` — datafeed health, checked once at the start of a backfill run. */
export const tbaStatusSchema = z.object({
  current_season: z.number(),
  max_season: z.number(),
  is_datafeed_down: z.boolean(),
});
export type TbaStatus = z.infer<typeof tbaStatusSchema>;

/** `GET /team/{key}` and elements of `GET /teams/{year}/{page}`. */
export const tbaTeamSchema = z.object({
  key: z.string(),
  team_number: z.number(),
  nickname: z.string().nullable(),
  // TBA reports null for some teams.
  rookie_year: z.number().int().nullish(),
});
export type TbaTeam = z.infer<typeof tbaTeamSchema>;
export const tbaTeamListSchema = z.array(tbaTeamSchema);

/** TBA's district assignment for an event — absent on non-district events. */
const tbaDistrictSchema = z.object({
  abbreviation: z.string(),
  display_name: z.string(),
  key: z.string(),
  year: z.number(),
});

export const tbaEventSchema = z.object({
  key: z.string(),
  // Required: a missing name is real drift.
  name: z.string(),
  year: z.number(),
  event_type: z.number(),
  start_date: z.string(),
  // Absent for offseason, preseason and non district events.
  week: z.number().nullish(),
  country: z.string().nullish(),
  state_prov: z.string().nullish(),
  district: tbaDistrictSchema.nullish(),
});
export type TbaEvent = z.infer<typeof tbaEventSchema>;

/** `GET /events/{year}` — bulk event list for a season. */
export const tbaEventListSchema = z.array(tbaEventSchema);

const tbaAllianceSchema = z.object({
  team_keys: z.array(z.string()),
  surrogate_team_keys: z.array(z.string()),
  dq_team_keys: z.array(z.string()),
  // TBA reports null or -1 for an alliance's score on an unplayed match.
  score: z.number().nullable(),
});

/** `videos[]` entry. `type` is a string, not an enum, so a new type cannot abort an ingest. */
const tbaMatchVideoSchema = z.object({
  type: z.string(),
  key: z.string(),
});

export const tbaMatchSchema = z.object({
  key: z.string(),
  event_key: z.string(),
  comp_level: z.enum(["qm", "ef", "qf", "sf", "f"]),
  set_number: z.number(),
  match_number: z.number(),
  time: z.number().nullable(),
  predicted_time: z.number().nullable(),
  actual_time: z.number().nullable(),
  // Empty string when the match is unplayed or (rarely) tied.
  winning_alliance: z.enum(["red", "blue", ""]),
  alliances: z.object({
    red: tbaAllianceSchema,
    blue: tbaAllianceSchema,
  }),
  // Stored verbatim.
  score_breakdown: z.unknown(),
  // Many responses omit this key, so never require it.
  videos: z.array(tbaMatchVideoSchema).nullish(),
});
export type TbaMatch = z.infer<typeof tbaMatchSchema>;

export const tbaMatchListSchema = z.array(tbaMatchSchema);

/**
 * `GET /team/{key}/media/{year}` element. Only `type`, `foreign_key` and
 * `team_keys` are required by TBA. `type` is a string, not an enum, so a new
 * type cannot abort an ingest.
 */
export const tbaMediaSchema = z.object({
  type: z.string(),
  foreign_key: z.string(),
  team_keys: z.array(z.string()),
  preferred: z.boolean().optional(),
  direct_url: z.string().optional(),
  view_url: z.string().optional(),
});
export type TbaMedia = z.infer<typeof tbaMediaSchema>;

export const tbaMediaListSchema = z.array(tbaMediaSchema);

/**
 * `GET /event/{key}/rankings` element. `sort_orders` vocabulary varies by
 * season, so `normalizeEventRankings` checks position 0's name.
 */
export const tbaEventRankingSchema = z.object({
  // `.int()`: the column is a SQLite INTEGER, so fail here instead.
  rank: z.number().int(),
  team_key: z.string(),
  matches_played: z.number(),
  dq: z.number(),
  qual_average: z.number().nullable(),
  sort_orders: z.array(z.number()).nullable(),
  extra_stats: z.array(z.number()).nullable(),
  record: z.object({ wins: z.number(), losses: z.number(), ties: z.number() }),
});
export type TbaEventRanking = z.infer<typeof tbaEventRankingSchema>;

/** `GET /event/{key}/rankings`. */
export const tbaEventRankingsResponseSchema = z
  .object({
    rankings: z.array(tbaEventRankingSchema),
    sort_order_info: z.array(z.object({ name: z.string(), precision: z.number() })),
    extra_stats_info: z.array(z.object({ name: z.string(), precision: z.number() })),
  })
  .nullable();
export type TbaEventRankingsResponse = z.infer<typeof tbaEventRankingsResponseSchema>;

/**
 * One playoff alliance from `GET /event/{key}/alliances` (not a match's red or
 * blue roster).
 * - `name` can be absent. Never `.default()` it: absence must stay visible.
 * - `picks` can be empty (unfilled slots) and has no maximum.
 * - `status` varies by `playoff_type` and can be missing, so it is
 *   `z.unknown().optional()`. Without `.optional()` Zod 4 requires the key.
 * - `declines` is required: its column is `NOT NULL`.
 */
export const tbaAllianceEntrySchema = z.object({
  declines: z.array(z.string()),
  name: z.string().nullish(),
  picks: z.array(z.string()),
  status: z.unknown().optional(),
});
export type TbaAllianceEntry = z.infer<typeof tbaAllianceEntrySchema>;

/** `GET /event/{key}/alliances`. */
export const tbaAllianceResponseSchema = z.array(tbaAllianceEntrySchema).nullable();
export type TbaAllianceResponse = z.infer<typeof tbaAllianceResponseSchema>;

/** `GET /districts/{year}` element. Missing counts are a real answer, never a guess. */
const tbaDistrictAdvancementCountsSchema = z.object({
  cmp: z.number().int().nonnegative(),
  dcmp: z.number().int().nonnegative(),
});

export const tbaDistrictListElementSchema = z.object({
  abbreviation: z.string(),
  display_name: z.string(),
  key: z.string(),
  year: z.number(),
  official_advancement_counts: tbaDistrictAdvancementCountsSchema.nullish(),
});
export type TbaDistrictListElement = z.infer<typeof tbaDistrictListElementSchema>;

/** `GET /districts/{year}`. */
export const tbaDistrictListSchema = z.array(tbaDistrictListElementSchema).nullable();
export type TbaDistrictListResponse = z.infer<typeof tbaDistrictListSchema>;

/**
 * `GET /district/{districtKey}/rankings` element. `event_points` stays
 * `z.unknown()`: it is stored verbatim, its shape varies by season, and Zod
 * would strip unmodelled fields. The publish layer parses it.
 */
export const tbaDistrictRankingSchema = z.object({
  team_key: z.string(),
  rank: z.number().int(),
  point_total: z.number(),
  rookie_bonus: z.number(),
  adjustments: z.number(),
  event_points: z.array(z.unknown()),
});
export type TbaDistrictRanking = z.infer<typeof tbaDistrictRankingSchema>;

/** `GET /district/{districtKey}/rankings`. */
export const tbaDistrictRankingsResponseSchema = z.array(tbaDistrictRankingSchema).nullable();
export type TbaDistrictRankingsResponse = z.infer<typeof tbaDistrictRankingsResponseSchema>;

/** `GET /district/{key}/events/keys` and `GET /event/{key}/teams/keys`. */
export const tbaKeysResponseSchema = z.array(z.string()).nullable();
export type TbaKeysResponse = z.infer<typeof tbaKeysResponseSchema>;

/** Award recipient. Either field may be null (person only or team only), and neither is required to be set. */
const tbaAwardRecipientSchema = z.object({
  team_key: z.string().nullable(),
  awardee: z.string().nullable(),
});

/**
 * `GET /event/{key}/awards` element. `award_type` is a number, not an enum: all
 * types must parse. Filtering happens in `normalizeEventAwards`.
 */
export const tbaEventAwardSchema = z.object({
  name: z.string(),
  award_type: z.number().int(),
  event_key: z.string(),
  recipient_list: z.array(tbaAwardRecipientSchema),
  year: z.number(),
});
export type TbaEventAward = z.infer<typeof tbaEventAwardSchema>;

/** `GET /event/{key}/awards`. */
export const tbaEventAwardsResponseSchema = z.array(tbaEventAwardSchema).nullable();
export type TbaEventAwardsResponse = z.infer<typeof tbaEventAwardsResponseSchema>;

/** `GET /event/{key}/teams/simple`, the registered roster. `/simple` returns a subset of `tbaTeamSchema`'s keys. */
export const tbaEventTeamsSimpleResponseSchema = z.array(tbaTeamSchema).nullable();
export type TbaEventTeamsSimpleResponse = z.infer<typeof tbaEventTeamsSimpleResponseSchema>;
