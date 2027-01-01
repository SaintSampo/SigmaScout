/**
 * Before any District Championship has started, bakes it over generated
 * schedules with the teams the district tier shows as Prequalified, Locked or In
 * range as its field.
 *
 * It is a second run request on purpose: the field depends on the main run's
 * output, so folding it into that request would change its signature and re-run
 * every district event. Nothing is posted until the field is settled.
 */
import { useMemo } from "react";
import type { DistrictArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import type { DistrictStageFinality } from "../../../../../packages/client/locks/districtLedgerRows.js";
import type { SimulatedDcmpBake, SimulatedDcmpField } from "../../../../../packages/client/locks/champLedgerRows.js";
import { assembleSimulatedDcmpBake, simulatedDcmpBakeView, type AssembledSimulatedDcmpBake } from "../../../../../packages/client/locks/districtRunAssembly.js";
import type { AsOfRewindView } from "./useAsOfRewind.js";
import { useDistrictSimulationRun, type DistrictSimulationRunRequest, type DistrictSimulationRunState } from "./useDistrictSimulationRun.js";

export interface UseSimulatedDcmpBakeOptions {
  /** True before any District Championship has started, in a district that publishes one. */
  readonly active: boolean;
  readonly asOf: AsOfRewindView | undefined;
  readonly artifact: DistrictArtifact;
  /** The championship to bake under. */
  readonly eventKey: string | undefined;
  /** `undefined` while inactive. */
  readonly field: SimulatedDcmpField | undefined;
  /** What has happened on the field, per event. The DCMP award slate reads eligibility from it. */
  readonly stageByEvent: ReadonlyMap<string, DistrictStageFinality>;
}

export interface SimulatedDcmpBakeResult {
  readonly bake: SimulatedDcmpBake;
  /** `""` while nothing is posted. The champ run's signature carries it. */
  readonly signature: string;
  readonly runState: DistrictSimulationRunState;
}

/** Posts nothing. */
const EMPTY_REQUEST: DistrictSimulationRunRequest = { events: [], signature: "" };

export function useSimulatedDcmpBake(options: UseSimulatedDcmpBakeOptions): SimulatedDcmpBakeResult {
  const { active, asOf, artifact, eventKey, field, stageByEvent } = options;

  const assembled = useMemo((): AssembledSimulatedDcmpBake | undefined => {
    if (!active || field?.status !== "ready" || asOf?.status !== "ready" || eventKey === undefined) return undefined;
    return assembleSimulatedDcmpBake({
      artifact,
      result: asOf.result,
      algorithmVersion: asOf.algorithmVersion,
      eventKey,
      roster: field.roster,
      stageByEvent,
    });
  }, [active, field, asOf, eventKey, artifact, stageByEvent]);

  const request = useMemo(
    (): DistrictSimulationRunRequest =>
      assembled?.status === "ready" ? { events: [assembled.request], signature: assembled.signature } : EMPTY_REQUEST,
    [assembled]
  );
  const runState = useDistrictSimulationRun(request);

  const bake = useMemo(() => simulatedDcmpBakeView({ asOf, assembled, runState }), [asOf, assembled, runState]);
  return { bake, signature: request.signature, runState };
}
