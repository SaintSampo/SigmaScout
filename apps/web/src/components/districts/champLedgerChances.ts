/**
 * The Champ Locks tab's two chance pieces: the "to be there" chance that weights
 * the DCMP row, and the second advancement run over the champ grand totals.
 *
 * "To be there" is just each team's marginal `chanceByTeam` from the district
 * run. No per run field membership is needed, because DCMP predictions come from
 * the real roster, or from one simulated Locked plus In range field before any
 * championship has started.
 */
import type {
  AdvancementChanceAwardDraw,
  AdvancementChanceInputs,
  AdvancementChanceTeam,
  AdvancementChanceWeightedTeam,
} from "../../../../../packages/core/districts/advancementChance.js";
import {
  champCutoffTuning,
  dcmpAwardCountDistribution,
  hypotheticalDcmpPart,
  hypotheticalDcmpTable,
  normalizedFieldRanks,
  type ChampCutoffSetting,
} from "../../../../../packages/core/districts/hypotheticalDcmp.js";
import type { DistrictArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import {
  prepareChanceRanking,
  reconcileAdvancementChances,
  type DistrictAdvancementChanceRun,
  type DistrictLedgerChanceModel,
} from "./districtLedgerChances.js";
import { dcmpAwardFinalAt, dcmpEligibilityAt } from "./dcmpAwardInputs.js";
import type { DistrictStageFinality } from "./districtLedgerRows.js";
import type { DistrictLedgerStatusModel } from "./districtLedgerStatus.js";
import {
  dcmpEventKeysFor,
  type ChampDcmpEstimate,
  type ChampLedgerTeam,
  type SimulatedDcmpField,
  type SimulatedDcmpPricing,
} from "./champLedgerRows.js";
import type { ChampLedgerStatusModel } from "./champLedgerStatus.js";
import {
  ledgerCutoffView,
  type LedgerRangeCall,
  rangeStateFromRun,
  type LedgerRangeLineRunInput,
  type LedgerRangeRunInput,
  type LedgerRangeState,
} from "./ledgerRangeState.js";
import { SHOW_SIMULATED_CHAMP_LIKELY_RANGE, type ChampNoCallReason, type LedgerCutoffView } from "./predictedCutoff.js";

export interface BuildChampAdvancementChanceRunOptions {
  readonly artifact: DistrictArtifact;
  /** The champ rows built at this position, sorted. */
  readonly teams: readonly ChampLedgerTeam[];
  /** The champ verdicts at the same position. */
  readonly statuses: ChampLedgerStatusModel;
  /** The per event run's signature, or `null` while it is in flight, which suppresses the request. */
  readonly runSignature: string | null;
  /** The rewind position id, so moving the slider always re-runs. */
  readonly positionId: string;
  /** The dcmp event key this fold read. */
  readonly dcmpEventKey: string | undefined;
  /** The per team field chance the grand totals were mixed at. It moves every grand total. */
  readonly fieldChanceByTeam: ReadonlyMap<string, number>;
  /**
   * From `buildChampAwardDraws`. When supplied, even empty, each team is posted
   * as split district and DCMP parts so the run decides the winning alliance and
   * the awards per run.
   */
  readonly awardDraws?: readonly AdvancementChanceAwardDraw[];
}

/**
 * The champ chance signature. Like `chanceSignature`, plus the dcmp event key and
 * the field chances. A shifted field chance changes no length or timestamp, so
 * without it the champ chances would go quietly stale.
 */
function champChanceSignature(
  options: BuildChampAdvancementChanceRunOptions,
  chanceTeams: AdvancementChanceInputs["teams"],
  excludedTeams: readonly string[]
): string {
  const { artifact, statuses, runSignature, positionId, dcmpEventKey, fieldChanceByTeam } = options;
  return [
    excludedTeams.join("+"),
    artifact.districtKey,
    artifact.generation,
    artifact.computedAt,
    String(artifact.cmpSlots),
    dcmpEventKey ?? "-",
    positionId,
    runSignature ?? "",
    String(statuses.reservedSlots),
    statuses.awardQualified.join("+"),
    statuses.prequalified.join("+"),
    [...fieldChanceByTeam]
      .map(([teamKey, chance]) => `${teamKey}=${chance.toFixed(6)}`)
      .sort()
      .join(","),
    chanceTeams.map((team) => `${team.teamKey}=${String(team.counts.length)}/${String(team.denominator)}`).join(","),
    // Champ mode only, appended: the award draws and each team's DCMP part.
    ...(options.awardDraws === undefined
      ? []
      : [
          champModeSignature(options.awardDraws),
          chanceTeams
            .map((team) =>
              team.dcmp === undefined
                ? `${team.teamKey}:-`
                : `${team.teamKey}:${String(team.dcmp.counts.length)}/${String(team.dcmp.denominator)}@${team.dcmp.fieldChance.toFixed(6)}w${team.dcmp.winChance.toFixed(6)}`
            )
            .join(","),
        ]),
  ].join("|");
}

function champModeSignature(awardDraws: readonly AdvancementChanceAwardDraw[]): string {
  const weighted = (entries: readonly AdvancementChanceWeightedTeam[]): string =>
    entries.map((entry) => `${entry.teamKey}*${entry.weight.toFixed(6)}`).join(";");
  return awardDraws
    .map(
      (draw) =>
        `${String(draw.awardType)}[${draw.countWeights.map((weight) => weight.toFixed(6)).join(";")}]{${weighted(draw.candidates)}}` +
        draw.pendingEvents.map((event) => `(${event.eventKey}:${weighted(event.entrants)})`).join("")
    )
    .join("/");
}

/**
 * The second advancement run: champ grand totals ranked against
 * `artifact.cmpSlots`, with the same refusals as `prepareChanceRanking`.
 */
export function buildChampAdvancementChanceRun(
  options: BuildChampAdvancementChanceRunOptions
): DistrictAdvancementChanceRun | undefined {
  const { artifact, teams, statuses, runSignature, awardDraws } = options;
  const prepared = prepareChanceRanking(teams, artifact.cmpSlots, runSignature);
  if (prepared === undefined) return undefined;

  // With award draws, each included team is posted as split parts.
  const byKey = new Map(teams.map((team) => [team.teamKey, team] as const));
  const chanceTeams: AdvancementChanceTeam[] =
    awardDraws === undefined
      ? prepared.chanceTeams
      : prepared.chanceTeams.map((chanceTeam) => {
          const team = byKey.get(chanceTeam.teamKey);
          if (team?.districtPart === undefined) return chanceTeam;
          const dcmp = team.dcmpPart;
          return {
            teamKey: chanceTeam.teamKey,
            counts: team.districtPart.counts,
            denominator: team.districtPart.denominator,
            ...(dcmp === undefined
              ? {}
              : {
                  dcmp: {
                    counts: dcmp.distribution.counts,
                    denominator: dcmp.distribution.denominator,
                    fieldChance: dcmp.fieldChance,
                    winChance: dcmp.winChance,
                  },
                }),
          };
        });

  const inputs: AdvancementChanceInputs = {
    teams: chanceTeams,
    slots: artifact.cmpSlots!,
    awardQualified: statuses.awardQualified,
    prequalified: statuses.prequalified,
    // Zero although the verdicts reserve slots. The run draws the DCMP's
    // consuming awards and winners itself, so reserving too would count them twice.
    reservedSlots: 0,
    ...(awardDraws === undefined ? {} : { awardDraws }),
  };
  return {
    inputs,
    signature: champChanceSignature(options, chanceTeams, prepared.excludedTeams),
    excludedTeams: prepared.excludedTeams,
  };
}

/** The same narrowing as `reconcileAdvancementChances`, so both tabs print numbers under the same chips. */
export function reconcileChampAdvancementChances(
  chanceByTeam: ReadonlyMap<string, number>,
  champStatuses: ChampLedgerStatusModel
): DistrictLedgerChanceModel {
  return reconcileAdvancementChances(chanceByTeam, champStatuses);
}

// The simulated line

/**
 * The chance of being in the DCMP field, with guarantees applied: Locked and
 * Prequalified read 1, Locked out reads 0, unranked teams are absent. When the
 * district tier is settled there is no run, so In range reads 1 and Out of range
 * 0. While the run is in flight those two are absent.
 */
export function champFieldChances(
  districtStatuses: DistrictLedgerStatusModel,
  rawChanceByTeam: ReadonlyMap<string, number> | undefined,
  districtTierSettled: boolean
): ReadonlyMap<string, number> {
  const byTeam = new Map<string, number>();
  for (const [teamKey, result] of districtStatuses.byTeam) {
    if (result.status === "locked" || result.status === "prequalified") {
      byTeam.set(teamKey, 1);
      continue;
    }
    if (result.status === "lockedOut") {
      byTeam.set(teamKey, 0);
      continue;
    }
    if (result.status !== "inRange" && result.status !== "outOfRange") continue;
    const raw = rawChanceByTeam?.get(teamKey);
    if (raw !== undefined) {
      byTeam.set(teamKey, raw);
      continue;
    }
    if (rawChanceByTeam === undefined && districtTierSettled) byTeam.set(teamKey, result.status === "inRange" ? 1 : 0);
  }
  return byTeam;
}

/** The minimum `dcmpSimulatedField` reads per team: the shown district status. */
export interface SimulatedFieldStatusModel {
  readonly byTeam: ReadonlyMap<string, { readonly status: string; readonly rangeCall?: LedgerRangeCall }>;
}

/**
 * The simulated DCMP field before any championship has started: the teams the
 * District Locks tab shows as Prequalified, Locked or In range.
 *
 * `pending` while the district line settles, so the roster is not baked twice.
 * `refused` when the line is No call or a team's capacity is unknown. Every arm
 * carries the Locked out and Declined teams, so their dash renders at once.
 */
export function dcmpSimulatedField(districtShown: SimulatedFieldStatusModel, state: LedgerRangeState): SimulatedDcmpField {
  const lockedOut = new Set<string>();
  for (const [teamKey, result] of districtShown.byTeam) {
    if (result.status === "lockedOut" || result.status === "declined") lockedOut.add(teamKey);
  }
  if (state.kind === "pending") return { status: "pending", lockedOut };
  if (state.kind === "noCall") return { status: "refused", lockedOut };
  const roster: string[] = [];
  const outOfRange = new Set<string>();
  for (const [teamKey, result] of districtShown.byTeam) {
    if (result.status === "capacityUnknown") return { status: "refused", lockedOut };
    if (result.status === "prequalified" || result.status === "locked" || result.status === "inRange") roster.push(teamKey);
    else if (result.status === "outOfRange") outOfRange.add(teamKey);
  }
  return { status: "ready", roster: roster.sort(), outOfRange, lockedOut };
}

/** The simulated DCMP as `champRangeState` reads it. */
export type SimulatedDcmpState = "pending" | "ready" | "unavailable";

/** A pending field is pending, a refused one unavailable, and a ready one whatever its bake is. */
export function simulatedDcmpState(pricing: SimulatedDcmpPricing): SimulatedDcmpState {
  if (pricing.field.status === "pending") return "pending";
  if (pricing.field.status === "refused") return "unavailable";
  return pricing.bake.status;
}

/** One district team as the estimate reads it: its district projection. */
export interface HypotheticalDcmpEstimateTeam {
  readonly teamKey: string;
  readonly projection: number;
}

export interface HypotheticalDcmpEstimatesOptions {
  readonly season: number;
  /** The DISTRICT pass's teams at this position: the projection a field rank is taken on. */
  readonly districtTeams: readonly HypotheticalDcmpEstimateTeam[];
  /** In 1, out 0, open the field chance; `undefined` for an open team whose chance is not in yet. */
  readonly fieldChanceFor: (teamKey: string) => number | undefined;
  /** K3, from `champCutoffTuning(season).setting.spreadScale`. */
  readonly spreadScale: number;
}

/** `noTable` is terminal (no earlier season to learn from). `awaitingFieldChances` is transient. */
export type HypotheticalDcmpEstimates =
  | { readonly kind: "ready"; readonly byTeam: ReadonlyMap<string, ChampDcmpEstimate> }
  | { readonly kind: "noTable" }
  | { readonly kind: "awaitingFieldChances" };

/**
 * Each district team's DCMP estimate by field rank in the chance weighted
 * district projections, read from the walk forward table. Nothing about the real
 * DCMP roster is read, so a rewound position needs no registrations.
 */
export function hypotheticalDcmpEstimates(options: HypotheticalDcmpEstimatesOptions): HypotheticalDcmpEstimates {
  const table = hypotheticalDcmpTable(options.season);
  if (table === undefined) return { kind: "noTable" };
  const ranked: { teamKey: string; projection: number; fieldChance: number }[] = [];
  for (const team of options.districtTeams) {
    const fieldChance = options.fieldChanceFor(team.teamKey);
    if (fieldChance === undefined) return { kind: "awaitingFieldChances" };
    ranked.push({ teamKey: team.teamKey, projection: team.projection, fieldChance });
  }
  const ranks = normalizedFieldRanks(ranked);
  const byTeam = new Map<string, ChampDcmpEstimate>();
  for (const team of ranked) {
    const part = hypotheticalDcmpPart(table, ranks.get(team.teamKey)!, options.spreadScale);
    byTeam.set(team.teamKey, { distribution: { counts: part.counts, denominator: part.denominator }, winChance: part.winChance });
  }
  return { kind: "ready", byTeam };
}

export interface BuildChampAwardDrawsOptions {
  readonly artifact: DistrictArtifact;
  /** The stage per event at the position; `undefined` at Now, where each event's `state` answers. */
  readonly stageByEvent?: ReadonlyMap<string, DistrictStageFinality>;
  /** Overrides the season's setting, for the backtest. */
  readonly setting?: ChampCutoffSetting;
  /** Whether the championship field is proven. While false, the empty "awards are final" list is not returned. Absent reads true. */
  readonly fieldProven?: boolean;
}

/**
 * Whether the district's championship awards are final at the position. While the
 * field is not proven, events the artifact has not seen may still give awards.
 */
export function champDcmpAwardsFinal(dcmpEventKeys: readonly string[], stageByEvent: ReadonlyMap<string, DistrictStageFinality>, fieldProven: boolean): boolean {
  return fieldProven && dcmpEventKeys.length > 0 && dcmpEventKeys.every((key) => stageByEvent.get(key)?.award ?? false);
}

/**
 * The DCMP judged award draws at one position: Impact, Engineering Inspiration,
 * Rookie All Star, in that order. None once every championship's awards are final
 * and the field is proven.
 *
 * Candidates and pending events come from `core/districts/dcmpAwardEligibility.ts`,
 * which the per event DCMP award slate reads too, with the same class weights.
 * These draws pick a count of winners per run, not per team chances, because
 * qualification is a joint event.
 */
export function buildChampAwardDraws(options: BuildChampAwardDrawsOptions): AdvancementChanceAwardDraw[] {
  const { artifact, stageByEvent } = options;
  const season = artifact.year;
  const setting = options.setting ?? champCutoffTuning(season).setting;

  const awardFinal = dcmpAwardFinalAt(artifact, stageByEvent);

  // A district with two championships still gets one set of draws: the count model is per district.
  const dcmpEventKeys = dcmpEventKeysFor(artifact);
  if (options.fieldProven !== false && dcmpEventKeys.length > 0 && dcmpEventKeys.every(awardFinal)) return [];

  const countWeights = dcmpAwardCountDistribution(season, artifact.districtKey, artifact.cmpSlots ?? 0, setting.countMode);
  return dcmpEligibilityAt(artifact, stageByEvent).map((entry) => ({
    awardType: entry.awardType,
    countWeights: [...countWeights[entry.awardType]],
    candidates: entry.candidates.map((candidate): AdvancementChanceWeightedTeam => ({ teamKey: candidate.teamKey, weight: candidate.weight })),
    pendingEvents: entry.pendingEvents.map((event) => ({
      eventKey: event.eventKey,
      entrants: event.entrants.map((entrant): AdvancementChanceWeightedTeam => ({ teamKey: entrant.teamKey, weight: entrant.weight })),
    })),
  }));
}

/** The terminal refusal reasons. */
export type { ChampNoCallReason };

/**
 * The one state both the chips and the cutoff view read:
 * - `settled`: DCMP awards are final, or `cmpSlots` is null; the rank rule stands.
 * - `pending`: something upstream is still computing.
 * - `simulated`: the champ run finished, excluded no team and returned a line.
 * - `noCall`: a terminal refusal. A transient condition is never `noCall`.
 */
export type ChampRangeState = LedgerRangeState;

/** A Worker run as `champRangeState` sees it. */
export type ChampRangeRunInput = LedgerRangeRunInput;

export interface ChampRangeStateInputs {
  /** The DCMP awards stage is final at the position. */
  readonly dcmpAwardsFinal: boolean;
  readonly cmpSlots: number | null;
  /** The per event run's signature, `null` while it is in flight. */
  readonly perEventRunSignature: string | null;
  /** The per event run failed in the Worker: terminal. Absent reads as false. */
  readonly perEventRunFailed?: boolean;
  readonly districtRun: ChampRangeRunInput;
  readonly estimates: HypotheticalDcmpEstimates["kind"];
  /** Supplied only before any championship has started. When set it is read instead of `estimates`. */
  readonly simulatedDcmp?: SimulatedDcmpState;
  /** Teams whose membership is `in` but whose DCMP row could not be priced. */
  readonly unpricedInTeams: number;
  readonly champRun: LedgerRangeLineRunInput;
}

/** Read by both the chips and the cutoff view, so they cannot disagree. */
export function champRangeState(inputs: ChampRangeStateInputs): ChampRangeState {
  if (inputs.dcmpAwardsFinal || inputs.cmpSlots === null) return { kind: "settled" };
  if (inputs.perEventRunFailed === true) return { kind: "noCall", reason: "workerError" };
  if (inputs.perEventRunSignature === null) return { kind: "pending" };

  const district = inputs.districtRun;
  if (district.built) {
    if (district.status === "error") return { kind: "noCall", reason: "workerError" };
    if (district.status !== "complete" || district.current === false) return { kind: "pending" };
  }

  if (inputs.simulatedDcmp !== undefined) {
    // A landed bake falls through to the champ run.
    if (inputs.simulatedDcmp === "pending") return { kind: "pending" };
    if (inputs.simulatedDcmp === "unavailable") return { kind: "noCall", reason: "unpricedDcmp" };
  } else {
    if (inputs.estimates === "noTable") return { kind: "noCall", reason: "noHistoryTable" };
    // Transient cases returned `pending` above, so a chance still missing is final.
    if (inputs.estimates === "awaitingFieldChances") return { kind: "noCall", reason: "noFieldChance" };
  }
  if (inputs.unpricedInTeams > 0) return { kind: "noCall", reason: "unpricedDcmp" };

  return rangeStateFromRun(inputs.champRun);
}

/** The minimum `champCutoffView` reads per team. */
export interface ChampCutoffViewTeam {
  readonly teamKey: string;
  readonly projection: number;
}

export interface ChampCutoffViewOptions {
  /** The one state the chips were cut with. */
  readonly state: ChampRangeState;
  /** The tab's sorted rows. */
  readonly teams: readonly ChampCutoffViewTeam[];
  /** The displayed statuses, after `applyChampRangeState` for the same state. */
  readonly displayStatus: (teamKey: string) => string | undefined;
  /** The midpoint view, built only for `settled`. */
  readonly settledView: () => LedgerCutoffView;
}

/**
 * The cutoff view from the same state the chips read, so the stat line, the
 * dashed rule and every chip describe one number. The champ tab keeps its own
 * wording by passing no tier.
 */
export function champCutoffView(options: ChampCutoffViewOptions): LedgerCutoffView {
  return ledgerCutoffView({ ...options, showLikelyRange: SHOW_SIMULATED_CHAMP_LIKELY_RANGE });
}
