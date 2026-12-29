/**
 * The two pure halves of the advancement chance: what gets posted to the Worker,
 * and what comes back gets printed. `advancementChances` owns the draws and
 * `locks.ts` owns the slots.
 *
 * A team whose grand total cannot be built is left out of the ranking. A chance
 * is a ranking, so each excluded rival can only raise the other chances, by at
 * most one slot each. So the run is refused once the excluded set alone could
 * fill the capacity, or nothing is open among the rest.
 *
 * When a chance disagrees with a verdict, the chip wins. A Locked team can read
 * below 1 because the pooled lock relies on points being conserved inside an
 * event, and not every part of the draw honours that. Such cases are counted,
 * never printed. Chances print only for `inRange` and `outOfRange`, and no
 * prediction ever feeds the `locks.ts` guarantee.
 */
import type {
  AdvancementChanceInputs,
  AdvancementChanceJointEvent,
  AdvancementChanceTeam,
} from "../../../../../packages/core/districts/advancementChance.js";
import { convolveDistrictGrandTotal } from "../../../../../packages/core/districts/ledgerSimulation.js";
import type { DistrictArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import {
  pointMassDistribution,
  type DistrictEventDistributions,
  type DistrictLedgerTeam,
  type DistrictPointDistribution,
} from "./districtLedgerRows.js";
import type { DistrictLedgerShownState } from "./districtFieldOverlay.js";
import type { DistrictLedgerStatusModel } from "./districtLedgerStatus.js";

/** One posted chance run: the inputs, the string the hook's effect keys on, and what the ranking had to leave out. */
export interface DistrictAdvancementChanceRun {
  readonly inputs: AdvancementChanceInputs;
  readonly signature: string;
  /** Teams left out of the ranking because their grand total could not be built, sorted. */
  readonly excludedTeams: readonly string[];
  /**
  /**
   * Open events drawn per team, not jointly, because there is no per run data
   * for them (a published sidecar), sorted. Set only when `distributions` was given.
   */
  readonly independentEventKeys?: readonly string[];
}

export interface BuildAdvancementChanceRunOptions {
  readonly artifact: DistrictArtifact;
  /** The rows built AT THIS POSITION, in `districtLedgerRows.ts`'s own sorted order. */
  readonly teams: readonly DistrictLedgerTeam[];
  /** The verdicts at the same position, for the qualifier sets and the reservation. */
  readonly statuses: DistrictLedgerStatusModel;
  /** The per event run's signature, or `null` while it is in flight, which suppresses the request. */
  readonly runSignature: string | null;
  /** The rewind position id, so moving the slider always re-runs. */
  readonly positionId: string;
  /** The same map the rows were built from. With it, events carrying `eventTotalByRun` are drawn jointly. */
  readonly distributions?: ReadonlyMap<string, DistrictEventDistributions>;
}

/**
 * The string the chance effect keys on. It is built from the inputs of the grand
 * totals, not the totals: folding half a million floats on every render would
 * cost more than the run.
 */
function chanceSignature(
  options: BuildAdvancementChanceRunOptions,
  teams: readonly AdvancementChanceTeam[],
  excludedTeams: readonly string[],
  jointEvents: readonly AdvancementChanceJointEvent[] = []
): string {
  const { artifact, statuses, runSignature, positionId } = options;
  const parts = [
    // Excluded teams by name, so a change in who is excluded re-runs.
    excludedTeams.join("+"),
    artifact.districtKey,
    artifact.generation,
    artifact.computedAt,
    String(artifact.dcmpSlots),
    positionId,
    runSignature ?? "",
    String(statuses.reservedSlots),
    statuses.awardQualified.join("+"),
    statuses.prequalified.join("+"),
    teams.map((team) => `${team.teamKey}=${String(team.counts.length)}/${String(team.denominator)}`).join(","),
  ];
  // Appended only when an event is drawn jointly.
  if (jointEvents.length > 0) {
    parts.push(
      `joint:${jointEvents.map((event) => `${event.eventKey}:${String(event.runs)}x${String(event.teamKeys.length)}`).join(",")}`,
      teams
        .filter((team) => (team.jointEventKeys?.length ?? 0) > 0)
        .map((team) => `${team.teamKey}@${team.jointEventKeys!.join("+")}`)
        .join(",")
    );
  }
  return parts.join("|");
}

/**
/**
 * The minimum a chance ranking needs from one team's row. Structural so the champ
 * tier's row model fits too.
 */
export interface ChanceRankingTeam {
  readonly teamKey: string;
  readonly hasOpenCategory: boolean;
  readonly grandTotal: {
    readonly kind: string;
    readonly earned?: number;
    readonly distribution?: DistrictPointDistribution;
  };
}

/**
 * Every refusal and the exclusion rule, shared with the champ tier. Only the
 * capacity differs between the tiers (`dcmpSlots` or `cmpSlots`).
 */
export function prepareChanceRanking(
  teams: readonly ChanceRankingTeam[],
  capacity: number | null,
  runSignature: string | null
): { readonly chanceTeams: AdvancementChanceTeam[]; readonly excludedTeams: readonly string[] } | undefined {
  if (capacity === null) return undefined;
  if (runSignature === null) return undefined;
  if (teams.length === 0) return undefined;
  if (!teams.some((team) => team.hasOpenCategory)) return undefined;

  const chanceTeams: AdvancementChanceTeam[] = [];
  const excludedTeams: string[] = [];
  let openAmongIncluded = false;
  for (const team of teams) {
    const cell = team.grandTotal;
    if (cell.kind !== "final" && cell.kind !== "open") {
      excludedTeams.push(team.teamKey);
      continue;
    }
    if (team.hasOpenCategory) openAmongIncluded = true;
    const distribution = cell.kind === "final" ? pointMassDistribution(cell.earned ?? 0) : cell.distribution;
    if (distribution === undefined) {
      excludedTeams.push(team.teamKey);
      continue;
    }
    chanceTeams.push({ teamKey: team.teamKey, counts: distribution.counts, denominator: distribution.denominator });
  }

  // `>=`: an excluded set that could take every slot leaves nothing to compete for.
  if (excludedTeams.length >= capacity) return undefined;
  // With nothing open left, a "chance" is just a 1 or a 0.
  if (!openAmongIncluded) return undefined;
  if (chanceTeams.length === 0) return undefined;

  return { chanceTeams, excludedTeams: [...excludedTeams].sort() };
}

/** Assembles one chance run, or refuses. A finished district refuses. */
export function buildAdvancementChanceRun(options: BuildAdvancementChanceRunOptions): DistrictAdvancementChanceRun | undefined {
  const { artifact, teams, statuses, runSignature } = options;
  const prepared = prepareChanceRanking(teams, artifact.dcmpSlots, runSignature);
  if (prepared === undefined) return undefined;

  const joint = options.distributions === undefined ? undefined : jointDrawParts(options, options.distributions, prepared.chanceTeams);
  const chanceTeams = joint?.teams ?? prepared.chanceTeams;
  const jointEvents = joint?.jointEvents ?? [];

  const inputs: AdvancementChanceInputs = {
    teams: chanceTeams,
    slots: artifact.dcmpSlots!,
    awardQualified: statuses.awardQualified,
    prequalified: statuses.prequalified,
    reservedSlots: statuses.reservedSlots,
    // Omitted, not empty, when nothing is drawn jointly.
    ...(jointEvents.length > 0 ? { jointEvents } : {}),
  };
  return {
    inputs,
    signature: chanceSignature(options, chanceTeams, prepared.excludedTeams, jointEvents),
    excludedTeams: prepared.excludedTeams,
    ...(joint === undefined ? {} : { independentEventKeys: joint.independentEventKeys }),
  };
}

/**
 * The joint inputs, built once per run. A row is joint when its event total is
 * open and the event's `eventTotalByRun` lists the team. A team with a joint row
 * gets counts for the rest of its points, convolved the same way as its grand
 * total cell, so its marginal still matches that cell.
 */
function jointDrawParts(
  options: BuildAdvancementChanceRunOptions,
  distributions: ReadonlyMap<string, DistrictEventDistributions>,
  chanceTeams: readonly AdvancementChanceTeam[]
): {
  readonly teams: AdvancementChanceTeam[];
  readonly jointEvents: AdvancementChanceJointEvent[];
  readonly independentEventKeys: readonly string[];
} {
  const rowsByKey = new Map(options.teams.map((team) => [team.teamKey, team] as const));
  const artifactTeamByKey = new Map(options.artifact.teams.map((team) => [team.teamKey, team] as const));
  const used = new Map<string, AdvancementChanceJointEvent>();
  const independent = new Set<string>();

  const teams = chanceTeams.map((chanceTeam): AdvancementChanceTeam => {
    const team = rowsByKey.get(chanceTeam.teamKey);
    const artifactTeam = artifactTeamByKey.get(chanceTeam.teamKey);
    if (team === undefined || artifactTeam === undefined || team.grandTotal.kind !== "open") return chanceTeam;
    const jointEventKeys: string[] = [];
    const rest: DistrictPointDistribution[] = [];
    const marginalEvents: string[] = [];
    for (const row of team.rows) {
      const cell = row.eventTotal;
      if (cell.kind === "final") {
        rest.push(pointMassDistribution(cell.earned));
        continue;
      }
      // An open grand total has every event total known. Otherwise keep the team's counts.
      if (cell.kind !== "open") return chanceTeam;
      const record = distributions.get(row.eventKey)?.eventTotalByRun;
      if (record !== undefined && record.teamKeys.includes(team.teamKey)) {
        jointEventKeys.push(row.eventKey);
        if (!used.has(row.eventKey)) {
          used.set(row.eventKey, { eventKey: row.eventKey, teamKeys: record.teamKeys, runs: record.runs, totals: record.totals });
        }
        continue;
      }
      marginalEvents.push(row.eventKey);
      rest.push(cell.distribution);
    }
    for (const eventKey of marginalEvents) independent.add(eventKey);
    if (jointEventKeys.length === 0) return chanceTeam;
    const counts = convolveDistrictGrandTotal(rest, Math.round(artifactTeam.rookieBonus), Math.round(artifactTeam.adjustments));
    return { teamKey: chanceTeam.teamKey, counts, denominator: 1, jointEventKeys };
  });

  const jointEvents = [...used.values()].sort((a, b) => (a.eventKey < b.eventKey ? -1 : a.eventKey > b.eventKey ? 1 : 0));
  return { teams, jointEvents, independentEventKeys: [...independent].sort() };
}

export interface DistrictLedgerChanceModel {
  /** `teamKey -> chance in [0, 1]`, for the teams whose chip actually prints one. */
  readonly byTeam: ReadonlyMap<string, number>;
  /** Teams whose chance disagreed with their verdict, sorted. Counted, never printed. */
  readonly gaps: readonly string[];
}

const PRINTS_A_CHANCE = new Set(["inRange", "outOfRange"]);

/** The minimum this needs from a status model. Structural so the champ model fits too. */
export interface VerdictLookup {
  readonly byTeam: ReadonlyMap<string, { readonly status: DistrictLedgerShownState }>;
}

/**
 * Narrows raw chances to what the chips allow and counts the disagreements. A
 * team absent from `chanceByTeam` is not a gap: award qualifiers and
 * prequalified teams are not in the points race.
 */
export function reconcileAdvancementChances(
  chanceByTeam: ReadonlyMap<string, number>,
  statuses: VerdictLookup
): DistrictLedgerChanceModel {
  const byTeam = new Map<string, number>();
  const gaps: string[] = [];

  for (const [teamKey, chance] of chanceByTeam) {
    const status = statuses.byTeam.get(teamKey)?.status;
    if (status === undefined) continue;
    if (PRINTS_A_CHANCE.has(status)) {
      byTeam.set(teamKey, chance);
      continue;
    }
    // The verdict wins.
    if ((status === "locked" || status === "prequalified") && chance < 1) gaps.push(teamKey);
    if (status === "lockedOut" && chance > 0) gaps.push(teamKey);
  }

  return { byTeam, gaps: gaps.sort() };
}
