/**
 * Live facts guard of the offline district publisher.
 *
 * During a live event the Worker writes facts (award winners, point rows, event
 * progress) into `v1/district/{districtKey}.json`. A publish from an older
 * corpus would take them back, and the Worker would not merge them again (its
 * next rankings request answers 304). So the publisher compares first and
 * refuses to upload if any of these would be lost, per event:
 * - `alliancesPicked`, `playoffsDone` or `awardsPosted` going from true to not true
 * - `qualMatchesPlayed` going down
 * - a `qualifyingAwards` entry (team, event, award type) disappearing
 * - an `eventPoints` row (team, event) disappearing
 *
 * Only events named by both artifacts are compared. A missing object is a first
 * publish, and an unparseable one is a shape change; neither is a regression.
 *
 * A read failure refuses any run that uploads, even with `--allow-regress`,
 * because the override must list what it overrides. A dry run with
 * `--check-live` only reports.
 *
 * No I/O and no environment here: the reader and logger are passed in.
 */
import { DistrictArtifactSchema, type DistrictArtifact } from "../packages/harness/pageArtifacts.js";

export type DistrictRegressionKind =
  | "alliancesPicked"
  | "playoffsDone"
  | "awardsPosted"
  | "qualMatchesPlayed"
  | "eventPointsRow"
  | "qualifyingAward";

/** One fact the published artifact holds and this run's artifact would take back. */
export interface DistrictRegression {
  readonly districtKey: string;
  readonly eventKey: string;
  /** Present for the two per team kinds only (`eventPointsRow`, `qualifyingAward`). */
  readonly teamKey?: string;
  readonly kind: DistrictRegressionKind;
  /** The published value, rendered. */
  readonly live: string;
  /** This run's value, rendered. */
  readonly next: string;
}

/** The body text, `null` when no object exists at the key, a throw for any other failure. */
export type PublishedReader = (bucket: string, key: string) => Promise<string | null>;

/** Thrown when the publisher must not upload. Its message is what the operator reads last. */
export class DistrictPublishRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DistrictPublishRefusedError";
  }
}

export interface LiveFactsOutcome {
  /** Districts compared against a published artifact. */
  readonly compared: number;
  /** Districts with no published object. */
  readonly notPublished: number;
  /** Districts whose published body does not parse as a district artifact. */
  readonly unparsed: number;
  /** Districts that could not be read. Only nonzero in `report` mode. */
  readonly unreadable: number;
  readonly regressions: readonly DistrictRegression[];
  /** `true` only when there were regressions and `--allow-regress` let the run go on. */
  readonly overridden: boolean;
}

/** How many published objects are read at once. */
const READ_CHUNK_SIZE = 16;

const KIND_NAMES: Readonly<Record<DistrictRegressionKind, string>> = {
  alliancesPicked: "alliances picked",
  playoffsDone: "playoffs done",
  awardsPosted: "awards posted",
  qualMatchesPlayed: "qualification matches played",
  eventPointsRow: "points row",
  qualifyingAward: "recorded award winner",
};

/** The three flags, in report order. */
const STATE_FLAGS = ["alliancesPicked", "playoffsDone", "awardsPosted"] as const;

/** One event's state, folded over every row that carries one: flags OR, played count max. State sits on rows, not on the event. */
interface FoldedState {
  alliancesPicked: boolean;
  playoffsDone: boolean;
  awardsPosted: boolean;
  qualMatchesPlayed: number;
}

/** What one artifact says about one event, in team order. */
interface EventFacts {
  /** `undefined` when no row carries a state block. */
  state: FoldedState | undefined;
  /** Each team's `eventPoints` total here. */
  readonly pointRows: Map<string, number>;
  /** Keyed by team and award type, so a repeated entry is one fact. */
  readonly awards: Map<string, { readonly teamKey: string; readonly awardType: number; readonly label: string }>;
}

type RowState = NonNullable<DistrictArtifact["teams"][number]["eventPoints"][number]["state"]>;

function awardId(teamKey: string, awardType: number): string {
  return `${teamKey}\n${awardType}`;
}

function foldState(facts: EventFacts, state: RowState | undefined): void {
  if (state === undefined) return;
  if (facts.state === undefined) {
    facts.state = { alliancesPicked: false, playoffsDone: false, awardsPosted: false, qualMatchesPlayed: 0 };
  }
  for (const flag of STATE_FLAGS) {
    if (state[flag]) facts.state[flag] = true;
  }
  if (state.qualMatchesPlayed > facts.state.qualMatchesPlayed) facts.state.qualMatchesPlayed = state.qualMatchesPlayed;
}

/** Every event an artifact names (by points, remaining event or award) with its facts. */
function factsByEvent(artifact: DistrictArtifact): Map<string, EventFacts> {
  const byEvent = new Map<string, EventFacts>();
  const factsFor = (eventKey: string): EventFacts => {
    let facts = byEvent.get(eventKey);
    if (facts === undefined) {
      facts = { state: undefined, pointRows: new Map(), awards: new Map() };
      byEvent.set(eventKey, facts);
    }
    return facts;
  };
  for (const team of artifact.teams) {
    for (const row of team.eventPoints) {
      const facts = factsFor(row.eventKey);
      foldState(facts, row.state);
      if (!facts.pointRows.has(team.teamKey)) facts.pointRows.set(team.teamKey, row.total);
    }
    for (const row of team.remainingEvents) foldState(factsFor(row.eventKey), row.state);
    for (const award of team.qualifyingAwards) {
      const facts = factsFor(award.eventKey);
      const id = awardId(team.teamKey, award.awardType);
      if (!facts.awards.has(id)) facts.awards.set(id, { teamKey: team.teamKey, awardType: award.awardType, label: award.label });
    }
  }
  return byEvent;
}

/**
 * Every fact `live` holds that `next` would lose, in a stable order. No state
 * on this run's side counts as a loss if `live` has a true flag or a played
 * count above zero. An empty list means the upload loses nothing.
 */
export function compareDistrictArtifacts(live: DistrictArtifact, next: DistrictArtifact): DistrictRegression[] {
  const liveFacts = factsByEvent(live);
  const nextFacts = factsByEvent(next);
  const shared = [...liveFacts.keys()].filter((eventKey) => nextFacts.has(eventKey)).sort();
  const districtKey = next.districtKey;
  const regressions: DistrictRegression[] = [];

  for (const eventKey of shared) {
    const was = liveFacts.get(eventKey)!;
    const now = nextFacts.get(eventKey)!;

    // Nothing can be lost when the published side has no state.
    if (was.state !== undefined) {
      for (const flag of STATE_FLAGS) {
        if (was.state[flag] && now.state?.[flag] !== true) {
          regressions.push({ districtKey, eventKey, kind: flag, live: "true", next: now.state === undefined ? "no state" : "false" });
        }
      }
      // No state on this run's side counts as zero played.
      if (was.state.qualMatchesPlayed > (now.state?.qualMatchesPlayed ?? 0)) {
        regressions.push({
          districtKey,
          eventKey,
          kind: "qualMatchesPlayed",
          live: String(was.state.qualMatchesPlayed),
          next: now.state === undefined ? "no state" : String(now.state.qualMatchesPlayed),
        });
      }
    }

    // Row presence only: a lower point total is not a lost fact.
    for (const [teamKey, total] of was.pointRows) {
      if (now.pointRows.has(teamKey)) continue;
      regressions.push({ districtKey, eventKey, teamKey, kind: "eventPointsRow", live: `a row totalling ${total}`, next: "absent" });
    }

    // Recorded award winners.
    for (const [id, award] of was.awards) {
      if (now.awards.has(id)) continue;
      regressions.push({
        districtKey,
        eventKey,
        teamKey: award.teamKey,
        kind: "qualifyingAward",
        live: `${award.label} (award type ${award.awardType})`,
        next: "absent",
      });
    }
  }
  return regressions;
}

/** One fact as one log line. */
export function formatDistrictRegression(regression: DistrictRegression): string {
  const where =
    `district ${regression.districtKey}, event ${regression.eventKey}` + (regression.teamKey === undefined ? "" : `, team ${regression.teamKey}`);
  return `publishDistricts: this run would lose a live fact: ${where}, ${KIND_NAMES[regression.kind]}: live ${regression.live}, this run ${regression.next}`;
}

type ReadResult = { readonly ok: true; readonly body: string | null } | { readonly ok: false; readonly message: string };

/**
 * Compares every district in `details` with its published artifact and logs a
 * summary plus one line per fact.
 *
 * `enforce` throws `DistrictPublishRefusedError` on a read failure, or on
 * regressions unless `allowRegress`. `report` logs and never throws.
 */
export async function guardLivePublish(args: {
  /** Printed, for example "before the bake". */
  readonly stage: string;
  readonly bucket: string;
  readonly details: ReadonlyArray<{ readonly key: string; readonly artifact: DistrictArtifact }>;
  readonly read: PublishedReader;
  readonly log: (line: string) => void;
  /** `enforce` for a run that uploads. `report` for a dry run with `--check-live`, which never fails. */
  readonly mode: "enforce" | "report";
  /** `true` under `--allow-regress`. Read in `enforce` mode only, and never for a read failure. */
  readonly allowRegress: boolean;
}): Promise<LiveFactsOutcome> {
  let compared = 0;
  let notPublished = 0;
  let unparsed = 0;
  let unreadable = 0;
  const regressions: DistrictRegression[] = [];

  for (let start = 0; start < args.details.length; start += READ_CHUNK_SIZE) {
    const chunk = args.details.slice(start, start + READ_CHUNK_SIZE);
    // Catch each read so no rejection goes unhandled while others are in flight.
    const results = await Promise.all(
      chunk.map(async (detail): Promise<ReadResult> => {
        try {
          return { ok: true, body: await args.read(args.bucket, detail.key) };
        } catch (cause) {
          // The message only: never the error object or a stack.
          return { ok: false, message: cause instanceof Error ? cause.message : String(cause) };
        }
      })
    );

    for (let index = 0; index < chunk.length; index += 1) {
      const detail = chunk[index]!;
      const result = results[index]!;
      if (!result.ok) {
        if (args.mode === "enforce") {
          throw new DistrictPublishRefusedError(
            `publishDistricts: refused ${args.stage}. Nothing was uploaded. The published "${detail.key}" could not be read: ${result.message}. A run that cannot read what is live does not publish, and --allow-regress does not change that.`
          );
        }
        unreadable += 1;
        args.log(`publishDistricts: the published "${detail.key}" could not be read: ${result.message}. It is not compared.`);
        continue;
      }
      if (result.body === null) {
        notPublished += 1;
        continue;
      }
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(result.body);
      } catch {
        unparsed += 1;
        args.log(`publishDistricts: the published "${detail.key}" is not JSON. That is a shape change, not a regression, so it is not compared.`);
        continue;
      }
      const parsed = DistrictArtifactSchema.safeParse(parsedJson);
      if (!parsed.success) {
        unparsed += 1;
        args.log(
          `publishDistricts: the published "${detail.key}" does not parse as a district artifact. That is a shape change, not a regression, so it is not compared.`
        );
        continue;
      }
      compared += 1;
      regressions.push(...compareDistrictArtifacts(parsed.data, detail.artifact));
    }
  }

  args.log(
    `publishDistricts: live check ${args.stage}: ${compared} district(s) compared, ${notPublished} not published yet, ${unparsed} not parseable, ${unreadable} unreadable, ${regressions.length} live fact(s) this run would lose`
  );
  for (const regression of regressions) args.log(formatDistrictRegression(regression));

  if (regressions.length === 0 || args.mode === "report") {
    return { compared, notPublished, unparsed, unreadable, regressions, overridden: false };
  }
  if (args.allowRegress) {
    args.log(`publishDistricts: --allow-regress was given, so the ${regressions.length} live fact(s) listed above will be overwritten by this run.`);
    return { compared, notPublished, unparsed, unreadable, regressions, overridden: true };
  }
  throw new DistrictPublishRefusedError(
    `publishDistricts: refused ${args.stage}. Nothing was uploaded. This run would lose ${regressions.length} live fact(s), listed above: the corpus is older than what is live, so run the ingest first and publish again. See "The offline district publish reads what is live first" in docs/worker-operations.md.`
  );
}
