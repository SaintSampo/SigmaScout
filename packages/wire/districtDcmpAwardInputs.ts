/**
 * Turns a district artifact into the DCMP award eligibility inputs. Shared by the browser and
 * the publisher so both read the same teams and held awards.
 */
import type { DcmpEligibilityTeam } from "../core/districts/dcmpAwardEligibility.js";
import type { DistrictAwardProfile } from "../core/districts/ledgerSimulation.js";
import type { DistrictArtifact } from "./pageArtifacts.js";

type DistrictArtifactTeam = DistrictArtifact["teams"][number];

/** Every artifact team, in artifact order, as `dcmpAwardEligibility` reads it. `profileOf` decides the rookie flag. */
export function dcmpEligibilityTeamsFromArtifact(
  artifact: DistrictArtifact,
  profileOf: (team: DistrictArtifactTeam) => DistrictAwardProfile
): DcmpEligibilityTeam[] {
  return artifact.teams.map((team) => {
    const districtEventKeys = new Set<string>();
    for (const row of team.eventPoints) if (row.tier === "district") districtEventKeys.add(row.eventKey);
    for (const row of team.remainingEvents) if (row.tier === "district") districtEventKeys.add(row.eventKey);
    return {
      teamKey: team.teamKey,
      rookie: profileOf(team).rookieState === "rookie",
      heldAwards: team.qualifyingAwards.map((award) => ({ eventKey: award.eventKey, awardType: award.awardType })),
      districtEventKeys: [...districtEventKeys],
    };
  });
}

/** Each event's competition week from the artifact's rows. A `null` week reads as never earlier. */
export function districtEventWeeksFromArtifact(artifact: DistrictArtifact): Map<string, number | null> {
  const weeks = new Map<string, number | null>();
  for (const team of artifact.teams) {
    for (const row of [...team.eventPoints, ...team.remainingEvents]) {
      if (!weeks.has(row.eventKey)) weeks.set(row.eventKey, row.week);
    }
  }
  return weeks;
}
