/** What the staged walk tests share: the rule switches, the take back scan and the PNW fixture. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./localData.js";
import { DistrictArtifactSchema, type DistrictArtifact, type DistrictEventState } from "../packages/wire/pageArtifacts.js";
import type { DistrictEventDistributions } from "../packages/client/locks/districtLedgerRows.js";

type Switches = Record<string, boolean>;

/** Switches every rule back on. Each walk test calls it after every test. */
export function allSwitchesOff(switches: Switches): void {
  for (const key of Object.keys(switches)) switches[key] = false;
}

/** Runs `body` with one rule off, leaving the others as they are. */
export function withSwitch<S extends Switches, T>(switches: S, key: keyof S & string, body: () => T): T {
  (switches as Switches)[key] = true;
  try {
    return body();
  } finally {
    (switches as Switches)[key] = false;
  }
}

/** Runs `body` with exactly one rule off, or none for `"on"`, and switches everything back on whatever happens. */
export function withOnlySwitch<S extends Switches, T>(switches: S, key: (keyof S & string) | "on", body: () => T): T {
  allSwitchesOff(switches);
  if (key !== "on") (switches as Switches)[key] = true;
  try {
    return body();
  } finally {
    allSwitchesOff(switches);
  }
}

/** Every team that held a place at one step and not at a later one. */
export function takeBacks<Step extends { readonly label: string }>(
  steps: readonly Step[],
  series: (step: Step) => ReadonlyMap<string, string>,
  held: (status: string) => boolean
): string[] {
  const lost: string[] = [];
  for (const teamKey of series(steps[0]!).keys()) {
    let heldAt = -1;
    for (let index = 0; index < steps.length; index++) {
      const status = series(steps[index]!).get(teamKey) ?? "absent";
      if (held(status)) {
        if (heldAt === -1) heldAt = index;
      } else if (heldAt !== -1) {
        lost.push(`${teamKey} ${series(steps[heldAt]!).get(teamKey)!} at "${steps[heldAt]!.label}", ${status} at "${steps[index]!.label}"`);
        break;
      }
    }
  }
  return lost;
}

export const FIXTURE_DIR = join(REPO_ROOT, "data", "fixtures", "phase10");
/** The committed 2026 PNW district file. */
export const pnwFixture: DistrictArtifact = DistrictArtifactSchema.parse(JSON.parse(readFileSync(join(FIXTURE_DIR, "district-2026pnw.json"), "utf8")));

/** Synthetic count of scheduled qualification matches. */
export const QUAL_TOTAL = 60;
export const NO_DISTRIBUTIONS: ReadonlyMap<string, DistrictEventDistributions> = new Map();
export const FINISHED_STATE: DistrictEventState = { qualMatchesPlayed: QUAL_TOTAL, qualMatchesTotal: QUAL_TOTAL, alliancesPicked: true, playoffsDone: true, awardsPosted: true };
