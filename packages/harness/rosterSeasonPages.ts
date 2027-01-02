/**
 * What a roster only season's pages can honestly carry before its game is out: each team's final
 * rating from the last game season, and each district's teams, events and slot counts. No points
 * and no predictions: those need the season's rules.
 */
import { TOTAL_METRIC_KEY } from "../core/algorithms/types.js";
import {
  artifactKey,
  DistrictRosterArtifactSchema,
  PAGE_ARTIFACT_SCHEMA_VERSION,
  TeamsArtifactSchema,
  type DistrictRosterArtifact,
  type TeamsArtifact,
} from "../wire/pageArtifacts.js";
import { SIGMA_METRIC_KEY } from "../wire/sigmaScore.js";

const LIVE_ARTIFACT_ORIGIN = "https://data.sigmascout.org";

/**
 * The live teams list for one algorithm version. A run that publishes only the roster season does
 * not replay the last game season, so it reads what the site already shows. Fails loudly when this
 * checkout's version is not the live one, since the pages would then carry no ratings.
 */
export async function fetchPublishedTeams(params: { season: number; algorithmId: string; version: string }): Promise<TeamsArtifact> {
  const key = artifactKey({ page: "teams", year: params.season, algorithmId: params.algorithmId, version: params.version });
  const res = await fetch(`${LIVE_ARTIFACT_ORIGIN}/${key}?cb=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`fetchPublishedTeams: ${key} answered ${res.status}; is ${params.algorithmId}@${params.version} the live version?`);
  return TeamsArtifactSchema.parse(await res.json());
}

type TeamsRow = TeamsArtifact["teams"][number];
export type CarriedMetric = TeamsRow["metrics"][string];

/** One algorithm's final teams list from the last game season, keyed by team. */
export interface PriorSeasonRatings {
  readonly season: number;
  readonly byTeam: ReadonlyMap<string, TeamsRow>;
}

export function priorSeasonRatingsFrom(artifact: TeamsArtifact): PriorSeasonRatings {
  return { season: artifact.season, byTeam: new Map(artifact.teams.map((row) => [row.teamKey, row])) };
}

/**
 * Only Total and its Sigma carry over. The scoring parts belong to last season's game, so they
 * would mislead on a page for the new one.
 */
export function carriedMetrics(row: TeamsRow | undefined): Record<string, CarriedMetric> {
  const out: Record<string, CarriedMetric> = {};
  if (row === undefined) return out;
  for (const key of [TOTAL_METRIC_KEY, SIGMA_METRIC_KEY]) {
    const metric = row.metrics[key];
    if (metric !== undefined) out[key] = metric;
  }
  return out;
}

/**
 * FIRST Championship slots per district, from FIRST's Championship Eligibility page
 * (https://www.firstinspires.org/resources/library/frc/championship-eligibility, read 2026-12-29).
 * Used only while TBA still reports none. California's 48 covers both of its championships.
 */
export const FIRST_PUBLISHED_CMP_SLOTS: Readonly<Record<string, number>> = {
  "2027ca": 48,
  "2027fch": 19,
  "2027fim": 85,
  "2027fin": 12,
  "2027fma": 23,
  "2027fnc": 18,
  "2027fsc": 7,
  "2027isr": 12,
  "2027ne": 32,
  "2027ont": 20,
  "2027pch": 13,
  "2027pnw": 20,
  "2027tx": 28,
  "2027win": 12,
};

/** TBA sends 0 before FIRST's numbers reach it, and no district has zero slots, so 0 means unknown. */
export function rosterSeasonSlots(districtKey: string, tba: { dcmpSlots: number | null; cmpSlots: number | null }): { dcmpSlots: number | null; cmpSlots: number | null } {
  const known = (count: number | null): number | null => (count !== null && count > 0 ? count : null);
  return { dcmpSlots: known(tba.dcmpSlots), cmpSlots: known(tba.cmpSlots) ?? FIRST_PUBLISHED_CMP_SLOTS[districtKey] ?? null };
}

/** TBA's event types 2 (district championship) and 5 (its divisions). */
export function rosterEventTier(eventType: number): "district" | "dcmp" {
  return eventType === 2 || eventType === 5 ? "dcmp" : "district";
}

export interface DistrictRosterEventInput {
  readonly eventKey: string;
  readonly name: string;
  readonly startDate: string;
  readonly week: number | null;
  readonly eventType: number;
}

export interface DistrictRosterTeamInput {
  readonly teamKey: string;
  readonly teamNumber: number;
  readonly nickname: string;
}

export interface BuildDistrictRosterParams {
  readonly districtKey: string;
  readonly year: number;
  readonly abbreviation: string;
  readonly displayName: string;
  readonly dcmpSlots: number | null;
  readonly cmpSlots: number | null;
  readonly events: readonly DistrictRosterEventInput[];
  readonly teams: readonly DistrictRosterTeamInput[];
  /** Every event's signed up teams. An absent event means its roster is unknown. */
  readonly registeredTeamsByEvent: ReadonlyMap<string, readonly string[]>;
  readonly priorByAlgorithm: ReadonlyMap<string, PriorSeasonRatings>;
  readonly generation: string;
  readonly computedAt: string;
}

export function buildDistrictRosterArtifact(params: BuildDistrictRosterParams): DistrictRosterArtifact {
  const events = [...params.events].sort((a, b) => a.startDate.localeCompare(b.startDate) || a.eventKey.localeCompare(b.eventKey));
  const rosters = new Map(events.map((event) => [event.eventKey, new Set(params.registeredTeamsByEvent.get(event.eventKey) ?? [])]));
  const priorSeasons = new Set([...params.priorByAlgorithm.values()].map((prior) => prior.season));
  if (priorSeasons.size > 1) {
    throw new Error(`buildDistrictRosterArtifact: the algorithms' ratings come from different seasons (${[...priorSeasons].join(", ")})`);
  }
  const [ratingsSeason] = priorSeasons;

  const teams = [...params.teams]
    .sort((a, b) => a.teamNumber - b.teamNumber || a.teamKey.localeCompare(b.teamKey))
    .map((team) => {
      const ratings: Record<string, CarriedMetric> = {};
      for (const [algorithmId, prior] of params.priorByAlgorithm) {
        const total = prior.byTeam.get(team.teamKey)?.metrics[TOTAL_METRIC_KEY];
        if (total !== undefined) ratings[algorithmId] = total;
      }
      return {
        teamKey: team.teamKey,
        teamNumber: team.teamNumber,
        nickname: team.nickname,
        eventKeys: events.filter((event) => rosters.get(event.eventKey)!.has(team.teamKey)).map((event) => event.eventKey),
        ratings,
      };
    });

  return DistrictRosterArtifactSchema.parse({
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation: params.generation,
    computedAt: params.computedAt,
    districtKey: params.districtKey,
    year: params.year,
    abbreviation: params.abbreviation,
    displayName: params.displayName,
    dcmpSlots: params.dcmpSlots,
    cmpSlots: params.cmpSlots,
    ...(ratingsSeason !== undefined ? { ratingsSeason } : {}),
    events: events.map((event) => ({
      eventKey: event.eventKey,
      name: event.name,
      startDate: event.startDate,
      week: event.week,
      tier: rosterEventTier(event.eventType),
    })),
    teams,
  });
}
