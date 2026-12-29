import { useCallback, useMemo, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/StateViews";
import { Surface } from "@/components/kit/Surface";
import { StartMatchPicker, type StartSelection } from "./StartMatchPicker.js";
import { RunControl } from "./RunControl.js";
import { useSimulationRun } from "./useSimulationRun.js";
import { RankDistributionTable } from "./RankDistributionTable.js";
import { buildRankDistributionRows } from "./rankRows.js";
import { decodePreScheduleResult } from "../../lib/preScheduleResult.js";
import { buildQualRows, buildSimulationInputs, defaultStartMatchKey, type SimulationInputs } from "../../lib/simulationInputs.js";
import { loadSimulationAsOf, usesSimulationAsOf } from "./simulationAsOf.js";
import type { AsOfFetchers } from "../districts/asOfRewind.js";
import type { EventArtifact, PublishedPreScheduleArtifact } from "../../../../../packages/harness/pageArtifacts.js";

/**
 * The Simulation tab shell. Ships the panel's THREE states — zero
 * qualification matches, qualification matches with no ranking-point
 * distributions, and the layout stack once both are cleared — plus the
 * pmf-presence predicate the route reads. Holds the ONE state this
 * component owns: the selected start `matchKey`, initialized lazily to
 * `defaultStartMatchKey` and never re-applied, because the Run handler and
 * the rank table both need the same selected start match, and a selection
 * owned by the picker would have to be lifted the moment either arrived.
 * The layout stack's picker position is filled by `StartMatchPicker`; the
 * run control and the rank-distribution table each still mount their own
 * child at the clearly-marked comment naming that position.
 *
 * This component itself constructs no Web Worker. `useSimulationRun()`
 * owns that lazily, inside its own `start()` handler — never at module
 * scope, never on mount. Radix keeps every `TabsContent` mounted with
 * `hidden`, so this component renders on EVERY event page view regardless
 * of which tab is active; a Worker constructed here (or by the hook
 * eagerly) would spawn on every event page load in the app. Calling
 * `useSimulationRun()` unconditionally is safe precisely because the hook
 * itself constructs nothing until its `start` is invoked — this is also
 * what lets a component test that never presses Run need no Worker mock
 * at all.
 */
export interface SimulationTabProps {
  artifact: EventArtifact;
  algorithmId: string;
  season: number;
  /**
   * The event's pre-schedule sidecar, or `null` when none is published for
   * it — fetched LAZILY by the route (`event.$eventKey.tsx`), never by
   * this component, because Radix keeps every `TabsContent`
   * mounted-but-hidden and a query here would fetch on every event page
   * load. Optional so every existing caller and test that predates the
   * sidecar keeps compiling and keeps its current behaviour: an omitted
   * prop is exactly the "this event has no baked result" case.
   */
  preSchedule?: PublishedPreScheduleArtifact | null;
  /**
   * True only while the sidecar query is genuinely in flight — the route
   * conjoins its own `enabled` gate before passing this, because a DISABLED
   * TanStack Query reports `pending` forever. Distinguishes "no baked
   * result is coming" from "the baked result has not landed yet", which is
   * what stops this tab claiming an empty state it is about to contradict.
   */
  preScheduleIsPending?: boolean;
  /**
   * The as-of object fetchers (`simulationAsOf.ts` `simulationAsOfFetchers`),
   * built by the route over its query cache. With them, an SPR rewind start
   * prices every remaining row from the model as it stood just before the
   * start match; without them (every test that predates Part 4) it reads the
   * stored rows, exactly as before. Nothing is fetched until Run is pressed.
   */
  asOfFetchers?: AsOfFetchers;
}

/** The event genuinely has zero published `qm` matches (rare). */
export const SIMULATION_EMPTY_STATE_HEADING = "No qualification matches to simulate";
export const SIMULATION_EMPTY_STATE_BODY =
  "This event doesn't have a qualification schedule yet. Check back once matches are published.";

/**
 * The same empty state for an event that has already PLAYED with no
 * qualification schedule (a finals only event such as 2026cmptx). Since spr
 * 8.0.0 such an event publishes no presim sidecar, and "yet" and "check back"
 * would be wrong for it.
 */
export const SIMULATION_EMPTY_STATE_PLAYED_BODY = "This event had no qualification matches, so there is no qualification tournament to simulate.";

/**
 * Qualification matches exist but not one of them carries both
 * `redRpPmf`/`blueRpPmf` (see `hasSimulatableRankInputs` below for the
 * mechanism). Two causes are stated, both hedged, neither asserted for any
 * one event: not every rating publishes the distributions, and offseason
 * events never carry them — this component does not read `eventType`,
 * and artifacts published before 260915-isq do not carry it, so it
 * genuinely cannot confirm offseason is the reason for any INDIVIDUAL
 * event, only that it is the usual one across the corpus. The no-explanation rule forbids naming an algorithm or the
 * dropdown here — guarded by a dedicated prohibition test in
 * `SimulationTab.test.tsx`.
 */
export const SIMULATION_UNAVAILABLE_HEADING = "Rank simulation isn't available for this event";
export const SIMULATION_UNAVAILABLE_BODY =
  "This event's matches have no ranking point odds, and the simulation needs them. Not every rating has them.";

/** The pre-run placeholder: nothing failed, nothing returned zero rows, there is simply no simulation output yet. */
export const SIMULATION_PRE_RUN_BODY = "Pick a match to start from, then update the simulation to see likely ranks.";

/** The heading on the card that holds the start picker and the run button. */
export const SIMULATION_START_HEADING = "Start from";

/** The layout stack's testid — the mount point the picker, run control and rank table each add a child to. */
export const SIMULATION_STACK_TESTID = "simulation-stack";

/** The pre-run placeholder paragraph's testid, distinct from the stack's own testid so a test can assert containment. */
export const SIMULATION_PRE_RUN_TESTID = "simulation-pre-run";

/**
 * The start-match picker's declared `max-height: 320px`. Named here (not
 * hand-picked) so `SimulationTabSkeleton`'s placeholder footprint is
 * grounded in the same declared geometry the real picker will render at,
 * keeping the pending and populated footprints from jumping when data lands.
 */
export const SIMULATION_SKELETON_PICKER_HEIGHT_PX = 320;

/**
 * The pmf-presence predicate the route and the input assembly both read:
 * does this event's qualification schedule carry AT LEAST ONE `qm` row
 * (across `artifact.matches` and `artifact.upcoming` together) with BOTH
 * `redRpPmf` and `blueRpPmf` present and non-empty. This answers only "is
 * this event in the pmf-bearing class at all" — it does NOT validate that
 * every remaining match after a chosen start match carries a pmf pair;
 * that sharper, per-row question belongs to `simulationInputs.ts`, which
 * is where a per-match gap actually changes what the Worker receives.
 * Making this predicate stricter here would show the unavailable state on
 * an event where the simulation could legitimately run over the rows that
 * DO carry pmfs.
 *
 * Reads the RAW artifact arrays, not the `mergeEventMatches`-produced
 * merged rows — `EventMatchRow` (`eventMatchAxis.ts`) deliberately carries
 * no pmf pair.
 *
 * Mechanism this predicate is detecting, recorded here so the next reader
 * does not have to rediscover it: pmf production gates on
 * `isRpEligibleEventType(match.eventType)` and on the algorithm pricing
 * ranking points at all. Offseason (TBA event type `99`) is a base tier event
 * in `EVENT_TYPE_TIERS` (`packages/core/rankingPoints/constants.ts`) since quick
 * task 261004-uyc, so an offseason event now carries pmfs and runs this tab. What
 * is still pmf less: a season with no RP rule module, an event type that has no
 * tier (such as `6`, Festival of Champions), and an algorithm that prices no
 * ranking points (OPR). In each the publisher's conditional spread OMITS the
 * `redRpPmf`/`blueRpPmf` keys entirely rather than writing an empty array, never
 * a degenerate certain-zero distribution — that would be a POSITIVE claim that
 * an alliance certainly earns no ranking points, which is false for a match that
 * does award RP under whatever rules that event ran.
 */
export function hasSimulatableRankInputs(artifact: EventArtifact): boolean {
  const hasBothPmfs = (row: { compLevel: string; redRpPmf?: readonly number[]; blueRpPmf?: readonly number[] }): boolean =>
    row.compLevel === "qm" && (row.redRpPmf?.length ?? 0) > 0 && (row.blueRpPmf?.length ?? 0) > 0;

  return artifact.matches.some(hasBothPmfs) || artifact.upcoming.some(hasBothPmfs);
}

/**
 * The pending state's placeholder, footprint-matching the populated stack
 * (mirrors `ElimsTabSkeleton`'s purpose) so the panel does not jump when data
 * lands: the same outer stack container with two `Skeleton` blocks — one
 * sized to the picker's declared max-height region, one short block in the
 * run control's position. Renders no empty state, no unavailable state and
 * no pre-run text of any kind — a skeleton asserts nothing about the data.
 */
export function SimulationTabSkeleton() {
  return (
    <div data-testid={SIMULATION_STACK_TESTID} className="flex flex-col gap-[var(--spacing-lg)]">
      <Skeleton className="w-full" style={{ height: `${SIMULATION_SKELETON_PICKER_HEIGHT_PX}px` }} />
      <Skeleton className="h-8 w-40" />
    </div>
  );
}

/**
 * Branches in a fixed order:
 *
 * 1. Zero qualification matches (`mergeEventMatches` over `qm` rows only,
 *    the same helper `QualsTab`/`ElimsTab` already use) — the canonical
 *    empty state. First because an event with no qualification matches
 *    also has no pmfs, and this sentence is the more specific and more
 *    accurate one there.
 * 2. Otherwise, `hasSimulatableRankInputs(artifact)` false — the canonical
 *    empty state again, this time with the unavailable heading/body. This
 *    IS a genuine absent-data state (nothing failed, but the data this
 *    feature needs genuinely does not exist for this event), unlike
 *    branch 3 below.
 * 3. Otherwise — the layout stack, top to bottom (start-match picker, run
 *    control, rank-distribution table): the picker, `RunControl`, and the
 *    rank-table position — `RankDistributionTable` when a completed,
 *    CURRENT result exists, otherwise the pre-run placeholder paragraph.
 *    The placeholder is rendered as a plain muted body paragraph,
 *    deliberately NOT `EmptyState`: nothing failed and nothing returned
 *    zero rows, there is simply no simulation output yet, and a centred
 *    empty-state block would replace the picker/run-control mount above
 *    it rather than sitting beneath them.
 */
export function SimulationTab({ artifact, algorithmId, season, preSchedule = null, preScheduleIsPending = false, asOfFetchers }: SimulationTabProps) {
  const qualRows = useMemo(() => buildQualRows(artifact), [artifact]);
  const hasPreSchedule = preSchedule !== null;

  // The reader's OWN choice — `null` until they make one. Kept separate
  // from the default below so "the reader has not chosen yet" stays a state
  // this component can actually observe.
  const [selection, setSelection] = useState<StartSelection | null>(null);

  // The default start MATCH follows the artifact while the reader has not
  // chosen one (quick task 261017-doy). It used to be computed once, in a
  // lazy initializer, so an unchosen start would not move mid-event. That is
  // exactly what a reader watching a live event needs it to do: pinned at
  // page load, every later Run re-simulated from a match that had since been
  // played, as a rewind over the stored predictions, and the rank table never
  // reflected the results coming in. The reader's OWN choice (`selection`
  // above) is never moved by this; only the unchosen default tracks the
  // first unplayed match, and on a fully played event the first match.
  const defaultMatchKey = useMemo<string | null>(() => defaultStartMatchKey(qualRows), [qualRows]);

  // The default applies only until the reader chooses, and the sidecar
  // outranks the default match: whenever a baked result exists, the
  // pre-schedule stop IS the opening view, for every covered event — live
  // and completed ones included, not only scheduleless ones.
  //
  // This is deliberately NOT folded into the lazy initializer above. The
  // sidecar is fetched lazily by the route and lands AFTER this component
  // first renders (Radix mounts it hidden on every event page), so an
  // initializer would have committed to a match selection before the baked
  // result ever arrived — and the sidecar precedence would then hold only
  // for events whose sidecar happened to be cached. Deriving it at render
  // time is what makes
  // "the baked result is what you see first" true on a cold load too.
  const effectiveSelection: StartSelection | null = useMemo(() => {
    if (selection !== null) return selection;
    if (hasPreSchedule) return { kind: "preSchedule" };
    return defaultMatchKey !== null ? { kind: "match", matchKey: defaultMatchKey } : null;
  }, [selection, hasPreSchedule, defaultMatchKey]);

  // The held selection is resolved against the CURRENT rows on every
  // render. A selected key no longer present in the current rows resolves
  // to "no selection" (never a neighbouring row) — and the held state is
  // NOT cleared on a miss, so a transient artifact shape (a live refetch
  // mid-flight) cannot permanently discard the reader's choice. The
  // pre-schedule kind is resolved against the sidecar's presence for the
  // same reason and with the same non-destructive discipline.
  const resolvedSelection: StartSelection | null =
    effectiveSelection === null
      ? null
      : effectiveSelection.kind === "preSchedule"
        ? hasPreSchedule
          ? effectiveSelection
          : null
        : qualRows.some((row) => row.matchKey === effectiveSelection.matchKey)
          ? effectiveSelection
          : null;

  const isPreScheduleSelected = resolvedSelection?.kind === "preSchedule";
  const resolvedMatchKey = resolvedSelection?.kind === "match" ? resolvedSelection.matchKey : null;

  const simulationInputs = useMemo(
    () => (resolvedMatchKey !== null ? buildSimulationInputs(artifact, resolvedMatchKey) : null),
    [artifact, resolvedMatchKey]
  );

  // The selected match's own qualification NUMBER — what the scope line names.
  const startMatchNumber = useMemo(() => {
    const selectedRow = resolvedMatchKey !== null ? qualRows.find((row) => row.matchKey === resolvedMatchKey) : undefined;
    return selectedRow ? selectedRow.matchNumber : null;
  }, [qualRows, resolvedMatchKey]);

  // The signature a completed result is checked against at RENDER time,
  // never in an effect. Detects a change of start match, a
  // match moving from upcoming to played (which changes remainingMatches's
  // length), a roster change (baselines.length) and a republished algorithm
  // version — the four ways this event's inputs can genuinely change under
  // the reader. Does NOT detect a pmf revised under an identical match count
  // and an identical algorithmVersion — a freshness check that overstated
  // its own reach would be worse than one that states its limit.
  const simulationSignature = useMemo(() => {
    const remainingCount = simulationInputs?.remainingMatches.length ?? 0;
    const baselineCount = simulationInputs?.baselines.length ?? 0;
    // The selection's KIND is folded in. Before the pre-schedule stop
    // existed a null selection folded to the literal "none"; a second
    // non-match selection therefore needs its own token, or the two would
    // be indistinguishable in the signature and a result computed under one
    // could be shown as current under the other. A real match key always
    // contains an underscore-qualified event key, so neither token can
    // collide with one.
    const selectionToken = isPreScheduleSelected ? "pre-schedule" : (resolvedMatchKey ?? "none");
    return `${artifact.algorithmVersion}|${selectionToken}|${remainingCount}|${baselineCount}`;
  }, [artifact.algorithmVersion, isPreScheduleSelected, resolvedMatchKey, simulationInputs]);

  const { state: runState, start: startRun } = useSimulationRun();

  const isResultCurrent = runState.status === "complete" && runState.signature === simulationSignature;
  const isRunning = runState.status === "running";
  // The button stays pressable on the pre-schedule stop even though pressing
  // it starts nothing: the reader's model is "this button shows me
  // the simulation for what I picked", and a disabled control there would
  // read as "this stop is broken" rather than "this stop is already
  // showing you its result".
  const canRun = simulationInputs !== null || isPreScheduleSelected;

  // Rows built ONLY when a completed result exists AND is current for the
  // present selection — the freshness gate has already been applied above
  // via `isResultCurrent`, so this performs no freshness check of its own.
  // Reads the completed `SimResult` exactly as exposed (`runState.result`)
  // — constructs no second Worker and repeats no run.
  const rankResult = useMemo(() => {
    // The baked path. Decoding is pure unpacking — no Worker, no
    // draws, no Monte Carlo — so the tab's first paint renders a full rank
    // table at zero client compute cost. It takes precedence over any run
    // state because the pre-schedule stop's result is not something a run
    // can produce.
    if (isPreScheduleSelected && preSchedule !== null) {
      const decoded = decodePreScheduleResult(preSchedule);
      return { rows: buildRankDistributionRows(decoded, artifact.teams), teamCount: decoded.rankHistograms.size };
    }
    if (runState.status !== "complete" || !isResultCurrent) return null;
    return { rows: buildRankDistributionRows(runState.result, artifact.teams), teamCount: runState.teamCount };
  }, [isPreScheduleSelected, preSchedule, runState, isResultCurrent, artifact.teams]);

  const handleRun = useCallback((): void => {
    // Pressing the button on the pre-schedule stop is a deliberate
    // no-op — the baked result is already on screen and re-showing it is
    // exactly what the reader asked for. Returning before `startRun` is
    // what keeps the client engine from running for this stop at all.
    if (isPreScheduleSelected) return;
    if (simulationInputs === null || resolvedMatchKey === null) return;
    // COMMIT the selection the run is about to be computed for. Until this
    // point the reader may never have touched the picker, leaving
    // `selection` null and the effective selection DERIVED — and a derived
    // selection re-evaluates when the lazily-fetched sidecar lands, which
    // could be mid-run. That flipped the tab to the pre-schedule stop under
    // a running simulation: the run control kept counting draws while the
    // table below it rendered baked data for a different start point, and
    // the picker silently jumped to "Before schedule release". Pressing the
    // button is an unambiguous act of choosing, so record it as one.
    setSelection({ kind: "match", matchKey: resolvedMatchKey });
    // An SPR rewind prices from the model as it stood just before the start
    // match (`simulationAsOf.ts`); the decision reads the ARTIFACT's own
    // algorithm, whose generation the as-of objects are keyed by. EPA, OPR and
    // a forward start send the stored rows, exactly as before.
    const startMatchKey = resolvedMatchKey;
    const loadAsOf =
      asOfFetchers !== undefined && usesSimulationAsOf(artifact.algorithmId, simulationInputs.isRewindStart)
        ? async () => {
            const plan = await loadSimulationAsOf({ artifact, startMatchKey }, asOfFetchers);
            return plan.status === "ready" ? { block: plan.block, baselines: plan.baselines, incompleteBaselineTeamKeys: plan.incompleteBaselineTeamKeys } : null;
          }
        : undefined;
    startRun({
      matches: simulationInputs.remainingMatches,
      baselines: simulationInputs.baselines,
      signature: simulationSignature,
      ...(loadAsOf !== undefined ? { loadAsOf } : {}),
    });
  }, [isPreScheduleSelected, resolvedMatchKey, simulationInputs, simulationSignature, startRun, asOfFetchers, artifact]);

  // The scope line's two disclosures describe the rows the CURRENT result was
  // drawn from. An as-of run prices its own rows, so once its result is on
  // screen the line counts that run's unpriced rows and incomplete baselines;
  // before any run, and for a stored run, it counts the stored rows as before.
  const scopeInputs: SimulationInputs | null = useMemo(() => {
    if (simulationInputs === null || runState.status !== "complete" || !isResultCurrent || runState.source !== "asOf") return simulationInputs;
    return {
      ...simulationInputs,
      excludedMatchKeys: runState.excludedMatchKeys ?? [],
      incompleteBaselineTeamKeys: runState.incompleteBaselineTeamKeys ?? [],
    };
  }, [simulationInputs, runState, isResultCurrent]);

  // Both early returns are now skipped when a baked result EXISTS: a
  // scheduleless event trips both — it has no qualification rows and
  // therefore no pmf-bearing row either — and would otherwise render an
  // empty state on top of a perfectly good pipeline result.
  //
  // While the sidecar is still in flight the honest answer is neither the
  // empty state (which the arriving result may contradict a moment later)
  // nor the stack (whose picker and run control describe inputs this event
  // may not have). It is the SKELETON: we do not know yet. Rendering the
  // stack there would show an offseason event an ENABLED run button over
  // the exact inputs `SIMULATION_UNAVAILABLE_*` exists to refuse, and show
  // a qualification-less event a picker with no controls in it at all.
  //
  // Note the deliberate asymmetry: an event that clears both guards renders
  // its stack IMMEDIATELY and never waits on the sidecar. A pending fetch
  // only defers the two states that would otherwise be wrong.
  //
  // `SIMULATION_UNAVAILABLE_*` still fires for offseason events once that
  // fetch resolves, and does so without a special case: the pipeline
  // structurally cannot publish a sidecar for an RP-ineligible event, so
  // `hasPreSchedule` is false exactly where that state is the right answer.
  if (!hasPreSchedule && qualRows.length === 0) {
    if (preScheduleIsPending) return <SimulationTabSkeleton />;
    return (
      <EmptyState
        heading={SIMULATION_EMPTY_STATE_HEADING}
        body={artifact.matches.length > 0 ? SIMULATION_EMPTY_STATE_PLAYED_BODY : SIMULATION_EMPTY_STATE_BODY}
      />
    );
  }

  if (!hasPreSchedule && !hasSimulatableRankInputs(artifact)) {
    if (preScheduleIsPending) return <SimulationTabSkeleton />;
    return <EmptyState heading={SIMULATION_UNAVAILABLE_HEADING} body={SIMULATION_UNAVAILABLE_BODY} />;
  }

  return (
    <div
      data-testid={SIMULATION_STACK_TESTID}
      data-simulation-source={rankResult !== null && !isPreScheduleSelected && runState.status === "complete" ? runState.source : undefined}
      className="flex flex-col gap-[var(--spacing-lg)]"
    >
      <Surface className="flex flex-col gap-[var(--spacing-md)] p-[var(--spacing-md)]">
      <h2 className="text-role-heading">{SIMULATION_START_HEADING}</h2>
      <StartMatchPicker
        rows={qualRows}
        selection={resolvedSelection}
        onSelect={setSelection}
        hasPreScheduleStop={hasPreSchedule}
        preScheduleScheduleCount={preSchedule?.scheduleCount}
        preScheduleDraws={preSchedule?.baked.draws}
        inputs={scopeInputs}
        startMatchNumber={startMatchNumber}
        // Inert for the duration of a run, so a mid-run click cannot
        // change the start match under a running simulation.
        disabled={isRunning}
      />
      <RunControl state={runState} isResultCurrent={isResultCurrent} canRun={canRun} onRun={handleRun} />
      </Surface>
      {/*
        The pre-run placeholder holds for the WHOLE run (no-streaming
        decision) — a running or errored state never reaches
        `rankResult !== null` above, so this branch is unconditional on run
        status, not merely on the table's own presence. Mounts
        `RankDistributionTable` here only once a completed, CURRENT result
        exists.
      */}
      {rankResult !== null ? (
        <RankDistributionTable rows={rankResult.rows} teamCount={rankResult.teamCount} season={season} algorithmId={algorithmId} />
      ) : (
        <p data-testid={SIMULATION_PRE_RUN_TESTID} className="text-role-body text-muted-foreground">
          {SIMULATION_PRE_RUN_BODY}
        </p>
      )}
    </div>
  );
}
