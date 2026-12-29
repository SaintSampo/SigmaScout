/**
 * What the URL carries. Every field resolves to a valid value or is absent, so
 * a hand edited param is safe to read. The pathname is the page view: do not add
 * a `view` param.
 */
import { z } from "zod";
import { PUBLISHED_ALGORITHM_IDS, type PublishedAlgorithmId } from "../../../../packages/harness/publishedAlgorithms.js";
import { DISTRICT_KEY_PATTERN } from "../../../../packages/core/districts/keys.js";
import { DEFAULT_SEASON, SEASONS } from "./seasons.js";
import { teamsSortKeyUniverse } from "./metricKeys.js";
import { resolveSortKey } from "./resolveSortKey.js";

const KNOWN_SEASONS = new Set<number>(SEASONS);

/** An unknown or retired algorithm id falls back to this, so old links still work. */
const DEFAULT_ALGORITHM: PublishedAlgorithmId = "spr";

/**
 * `year` falls back to `DEFAULT_SEASON`, not `CURRENT_SEASON`: the newest season
 * may be roster only, and the site always opens on one with results.
 */
export const RootSearchSchema = z.object({
  year: z.coerce
    .number()
    .int()
    .refine((year) => KNOWN_SEASONS.has(year))
    .catch(DEFAULT_SEASON),
  algorithm: z.enum(PUBLISHED_ALGORITHM_IDS).catch(DEFAULT_ALGORITHM),
});

export type RootSearch = z.infer<typeof RootSearchSchema>;

/**
 * `sort` is any string here because the valid keys depend on algorithm and
 * season; `resolveSortKey` checks it at run time.
 */
export const TeamsSearchSchema = RootSearchSchema.extend({
  sort: z.string().optional(),
  sortDir: z.enum(["asc", "desc"]).catch("desc"),
  /** Absent shows the Auto, Teleop, Endgame, Total view. */
  cols: z.literal("components").optional().catch(undefined),
  /**
   * Region filters. The valid values depend on the data, so an unknown one just
   * matches nothing. `applyYearChange` passes them through unchanged.
   */
  country: z.string().optional().catch(undefined),
  state: z.string().optional().catch(undefined),
  district: z.string().optional().catch(undefined),
  /** Table (absent) or scatter of the same filtered rows. */
  chart: z.literal("bubble").optional().catch(undefined),
  /** Bubble chart colour: Total tier (absent) or Sigma Score tier. */
  tint: z.literal("sigma").optional().catch(undefined),
});

export type TeamsSearch = z.infer<typeof TeamsSearchSchema>;

/** `sort` is optional because the year dropdown is on every route, not only ones that sort. */
export interface YearChangeableSearch extends RootSearch {
  sort?: string;
  sortDir?: "asc" | "desc";
}

/**
 * Every year control calls this. It keeps all fields and re-resolves `sort`,
 * since valid metric keys depend on the season.
 */
export function applyYearChange<S extends YearChangeableSearch>(current: S, newYear: number): S {
  return {
    ...current,
    year: newYear,
    // Not `metricKeysFor`: a grouped view sort like `phaseAuto` must survive.
    sort: current.sort === undefined ? undefined : resolveSortKey(current.sort, teamsSortKeyUniverse(current.algorithm, newYear)),
  };
}

/** Mirrors `EventSortKey` in `components/events-list/filterModel.ts` (lib does not import components). Update both together. */
const EVENT_SORT_KEYS = ["name", "week", "startDate", "teamCount", "matchCount", "playedMatchCount"] as const;

const DEFAULT_EVENT_SORT_KEY = "startDate";

/**
 * The sort fields are `eventSort`/`eventSortDir` on purpose: `applyYearChange`
 * rewrites any field named `sort` with a Teams metric key check, which would
 * turn an event sort into "total".
 */
export const EventsSearchSchema = RootSearchSchema.extend({
  // A 0 based week index or a special token. The enum comes first because
  // `z.coerce.number` would turn "champs" into NaN. Mirrors `WEEK_SPECIAL_VALUES`
  // in `filterModel.ts`; update both together.
  week: z.union([z.enum(["week0", "champs", "offseason", "other"]), z.coerce.number().int()]).optional().catch(undefined),
  country: z.string().optional().catch(undefined),
  state: z.string().optional().catch(undefined),
  district: z.string().optional().catch(undefined),
  eventSort: z.enum(EVENT_SORT_KEYS).catch(DEFAULT_EVENT_SORT_KEY),
  eventSortDir: z.enum(["asc", "desc"]).catch("asc"),
});

/** The team page's tabs. */
export const TEAM_TABS = ["overview", "history"] as const;

export const TeamSearchSchema = RootSearchSchema.extend({
  tab: z.enum(TEAM_TABS).catch("overview"),
});

export type TeamSearch = z.infer<typeof TeamSearchSchema>;

/**
 * The event page's tabs, in strip order. Listing an id here does not make it
 * reachable: the route decides which are registered and enabled.
 */
export const EVENT_TABS = ["teams", "quals", "alliances", "elims", "simulation"] as const;

/** The tab shown on arrival. Must be one the route has registered. Unknown ids in old links fall back to it. */
export const DEFAULT_EVENT_TAB = "teams";

/** The Teams tab's sort is local state on purpose, so it is not in the URL. */
export const EventSearchSchema = RootSearchSchema.extend({
  tab: z.enum(EVENT_TABS).catch(DEFAULT_EVENT_TAB),
});

export type EventTab = (typeof EVENT_TABS)[number];

/**
 * The Locks page's tabs. Shared links carry these ids, so keep them even where
 * the label differs ("District Locks" is `road-to-district-champs`).
 */
export const DISTRICT_TABS = ["road-to-district-champs", "champ-locks"] as const;

export const DEFAULT_DISTRICT_TAB = "road-to-district-champs";

/** The Locks page. `district` is optional: no selection is a valid state. */
export const DistrictsSearchSchema = RootSearchSchema.extend({
  /**
   * The TBA district key, checked with the same pattern the Worker uses. It goes
   * unencoded into an artifact path and fetch URL, so never loosen this.
   */
  district: z.string().regex(DISTRICT_KEY_PATTERN).optional().catch(undefined),
  tab: z.enum(DISTRICT_TABS).catch(DEFAULT_DISTRICT_TAB),
  /**
   * The Rewind position, a timeline step id. Valid ids depend on loaded data, so
   * `resolveDistrictTimelinePosition` checks it; an unknown id means "now".
   */
  at: z.string().optional().catch(undefined),
  /** The team number whose drawer is open. */
  drawerTeam: z.coerce.number().int().optional().catch(undefined),
  /** The drawer's cell id; an unknown id means closed. */
  drawerCell: z.string().optional().catch(undefined),
});

export type DistrictTab = (typeof DISTRICT_TABS)[number];

/**
 * The match page adds nothing. Its season comes from the match key, never from
 * `?year=`, which only drives the ribbon dropdown.
 */
export const MatchSearchSchema = RootSearchSchema;
