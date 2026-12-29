/**
 * The web's award slate inputs at one position. Its own module so that
 * `champLedgerChances.ts` and `districtRunAssembly.ts` share it without
 * importing each other.
 */
import { dcmpAwardEligibility, type DcmpAwardEligibility } from "../../../../../packages/core/districts/dcmpAwardEligibility.js";
import { buildDcmpAwardSlate, type DcmpAwardSlateInput } from "../../../../../packages/core/districts/dcmpAwardSlate.js";
import { buildDistrictAwardSlate, districtAwardEligibility, type AwardSlateInput } from "../../../../../packages/core/districts/awardSlate.js";
import { champCutoffTuning } from "../../../../../packages/core/districts/hypotheticalDcmp.js";
import { dcmpEligibilityTeamsFromArtifact, districtEventWeeksFromArtifact } from "../../../../../packages/harness/districtDcmpAwardInputs.js";
import type { DistrictArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import { dcmpEventKeysFor } from "./champLedgerRows.js";
import { awardProfileOrZero, deriveStageFromState, tierEvents, type DistrictStageFinality } from "./districtLedgerRows.js";

/**
 * Whether an event's awards are final at the position: `stageByEvent` where it
 * has the event, else the event entry's own `state`, else false.
 */
export function dcmpAwardFinalAt(
  artifact: DistrictArtifact,
  stageByEvent?: ReadonlyMap<string, DistrictStageFinality>
): (eventKey: string) => boolean {
  const nowAwardFinal = new Map<string, boolean>();
  for (const team of artifact.teams) {
    for (const tier of ["district", "dcmp"] as const) {
      for (const entry of tierEvents(team, tier)) {
        if (!nowAwardFinal.has(entry.eventKey)) nowAwardFinal.set(entry.eventKey, deriveStageFromState(entry.state).final.award);
      }
    }
  }
  return (eventKey: string): boolean => stageByEvent?.get(eventKey)?.award ?? nowAwardFinal.get(eventKey) ?? false;
}

/** Each artifact team's award profile, the zero profile for a team with none. */
function profileOfArtifact(artifact: DistrictArtifact): (teamKey: string) => ReturnType<typeof awardProfileOrZero> {
  const byKey = new Map(artifact.teams.map((team) => [team.teamKey, team] as const));
  return (teamKey) => awardProfileOrZero(byKey.get(teamKey));
}

/** DCMP Impact, Engineering Inspiration and Rookie All Star eligibility at one position. */
export function dcmpEligibilityAt(
  artifact: DistrictArtifact,
  stageByEvent: ReadonlyMap<string, DistrictStageFinality> | undefined
): DcmpAwardEligibility {
  return dcmpAwardEligibility({
    season: artifact.year,
    teams: dcmpEligibilityTeamsFromArtifact(artifact, awardProfileOrZero),
    awardFinal: dcmpAwardFinalAt(artifact, stageByEvent),
    profileOf: profileOfArtifact(artifact),
  });
}

/**
 * The DCMP award slate for one request. It reads the same eligibility and count
 * mode as the champ draws. `"wholeChampionship"` is for the simulated DCMP that
 * stands for a whole championship.
 */
export function dcmpAwardSlateAt(
  artifact: DistrictArtifact,
  stageByEvent: ReadonlyMap<string, DistrictStageFinality> | undefined,
  target: { readonly eventKey: string } | "wholeChampionship"
): DcmpAwardSlateInput {
  const setting = champCutoffTuning(artifact.year).setting;
  return buildDcmpAwardSlate({
    season: artifact.year,
    districtKey: artifact.districtKey,
    cmpSlots: artifact.cmpSlots ?? 0,
    dcmpEventKeys: dcmpEventKeysFor(artifact),
    target,
    eligibility: dcmpEligibilityAt(artifact, stageByEvent),
    setting,
  });
}

/**
 * The district award slate for one request. It lists every artifact team entered
 * at the event; the input builder later fits it to the real award field. Throws
 * `UnknownAwardSlateSeasonError` or `UnknownSeasonAwardListError` for a season
 * with no table or list.
 */
export function districtAwardSlateAt(
  artifact: DistrictArtifact,
  stageByEvent: ReadonlyMap<string, DistrictStageFinality> | undefined,
  eventKey: string
): AwardSlateInput {
  const teams = dcmpEligibilityTeamsFromArtifact(artifact, awardProfileOrZero);
  const weeks = districtEventWeeksFromArtifact(artifact);
  const eligibility = districtAwardEligibility({
    season: artifact.year,
    eventKey,
    teams,
    weekOf: (key) => weeks.get(key) ?? null,
    awardFinal: dcmpAwardFinalAt(artifact, stageByEvent),
    profileOf: profileOfArtifact(artifact),
  });
  const entered = new Set(teams.filter((team) => team.districtEventKeys.includes(eventKey)).map((team) => team.teamKey));
  return buildDistrictAwardSlate({
    season: artifact.year,
    awardField: [...entered].map((teamKey) => ({ teamKey })),
    eligibility: eligibility.filter((entry) => entered.has(entry.teamKey)),
  });
}
