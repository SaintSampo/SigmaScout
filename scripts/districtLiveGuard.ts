/**
 * The live districts guard of the offline district publisher.
 *
 * The Worker owns `v1/district/{districtKey}.json` while one of the district's events is
 * live and for 24 hours after. The publisher's corpus copy is older and uses a hindsight
 * awards flag, so uploading it could take back a lock the page already showed. A live
 * district is skipped (nothing of it is uploaded or written); it never refuses the run,
 * because in season some district is live for days at a time.
 *
 * The clock rule. Windows come from `buildLiveWindowsManifest`, so this module has no
 * window bounds of its own. Live means the builder keeps the window at the clock AND it
 * has opened, which matches the Worker (`apps/worker/src/districtRefresh.ts`). Membership
 * is the manifest's `districtKey`, with no event type test, so it cannot disagree with
 * the Worker. An event the builder can give no window at all (no match, unparsable start
 * date) is read as live for its whole season year.
 *
 * The evidence rule. The Worker reads an already published manifest, which may hold an
 * event's calendar window (built before its schedule existed). That stays open about a
 * day longer than the match window. So for an event still inside its calendar window plus
 * 24 hours, the district is also skipped when this run would newly write `awardsPosted`
 * true, or would write a lower point value than the published file holds.
 *
 * The index. A skipped district keeps its published row, because a row composed from the
 * corpus can contradict the detail file the Worker owns.
 *
 * `--allow-live` publishes the listed districts anyway. A dry run only prints. A check
 * that cannot run refuses any run that uploads, with or without `--allow-live`.
 *
 * The clock, corpus, reader and logger are all handed in, so tests need no network.
 */
import type { Corpus } from "../packages/corpus/db.js";
import { buildLiveWindowsManifest, DISTRICT_AWARDS_WATCH_MS, probeWindowFor } from "../packages/harness/manifests.js";
import { DistrictArtifactSchema, DistrictsIndexArtifactSchema, type DistrictArtifact, type DistrictsIndexArtifact } from "../packages/harness/pageArtifacts.js";
import { DistrictPublishRefusedError, type PublishedReader } from "./districtPublishGuard.js";

/** Every line this module logs, and every message it throws, contains this text. */
export const LIVE_DISTRICT_MARKER = "live district";

/** The `generation` handed to the builder. A label only: that manifest is never published. */
const LIVE_GUARD_GENERATION = "district-live-guard-not-published";

/** `nowMs: 0` switches the builder's retention off, so it lists every event it can give a window. */
const RETENTION_OFF_NOW_MS = 0;

export interface RunDistrictEvent {
  readonly eventKey: string;
  /** TBA's YYYY-MM-DD, or `null`. */
  readonly startDate: string | null;
}

/** One district of the run, with every event the publisher lists for it. */
export interface RunDistrict {
  /** TBA's year prefixed key, `"2026pnw"`. */
  readonly districtKey: string;
  readonly season: number;
  readonly events: readonly RunDistrictEvent[];
}

export interface LiveDistrictEvent {
  readonly districtKey: string;
  readonly eventKey: string;
  /** `matches`: the window is from the event's match times. `calendar`: from its start date, the corpus holds no match for it. `no-window`: the builder can give it none. */
  readonly basis: "matches" | "calendar" | "no-window";
  /** The builder's own bounds, `null` for `no-window`. */
  readonly startMs: number | null;
  readonly endMs: number | null;
  /** `endMs + DISTRICT_AWARDS_WATCH_MS`, for printing. */
  readonly watchedUntilMs: number | null;
}

function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Every event that makes a district of the run live at `nowMs`, sorted by district key,
 * then event key. The builder is asked a second time with retention off, to tell an event
 * past its watch from one it can give no window.
 */
export function liveDistrictEventsAt(db: Corpus, args: { readonly districts: readonly RunDistrict[]; readonly nowMs: number }): LiveDistrictEvent[] {
  const { districts, nowMs } = args;
  if (!Number.isFinite(nowMs)) {
    throw new Error(`districtLiveGuard: the clock (${String(nowMs)}) is not a finite number of milliseconds, so no district can be read as live or as not live`);
  }
  if (districts.length === 0) return [];

  const runDistrictKeys = new Set(districts.map((district) => district.districtKey));
  const seasons = [...new Set(districts.map((district) => district.season))].sort((a, b) => a - b);
  const manifest = buildLiveWindowsManifest(db, { seasons, generation: LIVE_GUARD_GENERATION, computedAt: new Date(nowMs).toISOString(), nowMs });

  const live: LiveDistrictEvent[] = [];
  for (const window of manifest.windows) {
    // A null key is not a district event.
    if (typeof window.districtKey !== "string" || !runDistrictKeys.has(window.districtKey)) continue;
    // The builder also keeps windows that have not opened yet.
    if (!(window.startMs <= nowMs)) continue;
    live.push({
      districtKey: window.districtKey,
      eventKey: window.eventKey,
      basis: window.inferred ? "calendar" : "matches",
      startMs: window.startMs,
      endMs: window.endMs,
      watchedUntilMs: window.endMs + DISTRICT_AWARDS_WATCH_MS,
    });
  }

  // Only a district of the clock's UTC year can be made live by an event with no window.
  const clockYear = new Date(nowMs).getUTCFullYear();
  const inDoubt = districts.filter((district) => district.season === clockYear);
  if (inDoubt.length > 0) {
    const everything = buildLiveWindowsManifest(db, {
      seasons,
      generation: LIVE_GUARD_GENERATION,
      computedAt: new Date(nowMs).toISOString(),
      nowMs: RETENTION_OFF_NOW_MS,
    });
    // By event key alone, whatever district key the window carries.
    const hasWindow = new Set(everything.windows.map((window) => window.eventKey));
    for (const district of inDoubt) {
      for (const event of district.events) {
        if (hasWindow.has(event.eventKey)) continue;
        live.push({ districtKey: district.districtKey, eventKey: event.eventKey, basis: "no-window", startMs: null, endMs: null, watchedUntilMs: null });
      }
    }
  }
  return live.sort((a, b) => byText(a.districtKey, b.districtKey) || byText(a.eventKey, b.eventKey));
}

function instant(ms: number | null): string {
  return ms === null ? "none" : new Date(ms).toISOString();
}

function liveEventLine(event: LiveDistrictEvent): string {
  if (event.basis === "no-window") {
    return (
      `publishDistricts: ${LIVE_DISTRICT_MARKER} ${event.districtKey}: event ${event.eventKey} has no match and no usable start date in the corpus, so no window can be built for it. Its season is the current year, so it is read as live.`
    );
  }
  const source = event.basis === "matches" ? "from its match times" : "from its start date, the corpus holds no match for it";
  return (
    `publishDistricts: ${LIVE_DISTRICT_MARKER} ${event.districtKey}: event ${event.eventKey} is inside its window or within 24 hours after it. ` +
    `Window ${instant(event.startMs)} to ${instant(event.endMs)}, ${source}. The Worker watches it until ${instant(event.watchedUntilMs)}.`
  );
}

export interface LiveDistrictsCheck {
  /** The live events of districts not in `alreadyListed`. */
  readonly live: readonly LiveDistrictEvent[];
  /** Their distinct district keys, sorted. */
  readonly liveDistrictKeys: readonly string[];
  /** `true` only in `enforce` mode with `allowLive` and something live. */
  readonly overridden: boolean;
  /** `true` only in `notice` mode when the check could not run. */
  readonly unchecked: boolean;
}

/**
 * The clock check: prints the live events and returns them. It throws only when the
 * windows cannot be built on a run that uploads (`enforce` mode). The district keys come
 * back in every mode; the caller decides what they mean.
 */
export function checkLiveDistricts(args: {
  /** Printed: "before the bake" or "before the first upload". */
  readonly stage: string;
  readonly db: Corpus;
  readonly districts: readonly RunDistrict[];
  readonly nowMs: number;
  readonly log: (line: string) => void;
  /** District keys an earlier pass printed: neither printed nor returned again. */
  readonly alreadyListed?: ReadonlySet<string>;
  readonly mode: "enforce" | "notice";
  readonly allowLive: boolean;
}): LiveDistrictsCheck {
  const alreadyListed = args.alreadyListed ?? new Set<string>();
  let everyLiveEvent: LiveDistrictEvent[];
  try {
    everyLiveEvent = liveDistrictEventsAt(args.db, { districts: args.districts, nowMs: args.nowMs });
  } catch (cause) {
    // The message only: never the error object or a stack.
    const message = cause instanceof Error ? cause.message : String(cause);
    if (args.mode === "notice") {
      args.log(`publishDistricts: the ${LIVE_DISTRICT_MARKER} check could not run ${args.stage}: ${message}. A dry run goes on.`);
      return { live: [], liveDistrictKeys: [], overridden: false, unchecked: true };
    }
    throw new DistrictPublishRefusedError(
      `publishDistricts: refused ${args.stage}. Nothing was uploaded. The ${LIVE_DISTRICT_MARKER} check could not run: ${message}. ` +
        `A run that cannot tell whether a district is live does not publish, and --allow-live does not change that.`
    );
  }
  const live = everyLiveEvent.filter((event) => !alreadyListed.has(event.districtKey));
  const liveDistrictKeys = [...new Set(live.map((event) => event.districtKey))].sort(byText);
  if (live.length === 0) return { live, liveDistrictKeys, overridden: false, unchecked: false };

  for (const event of live) args.log(liveEventLine(event));
  if (args.mode === "notice") {
    args.log(
      `publishDistricts: --dry-run uploads nothing, so this is a notice. A run that uploads would skip the ${liveDistrictKeys.length} ${LIVE_DISTRICT_MARKER}(s) listed above, unless --allow-live is given.`
    );
    return { live, liveDistrictKeys, overridden: false, unchecked: false };
  }
  if (args.allowLive) {
    args.log(`publishDistricts: --allow-live was given, so this run publishes the ${liveDistrictKeys.length} ${LIVE_DISTRICT_MARKER}(s) listed above too.`);
    return { live, liveDistrictKeys, overridden: true, unchecked: false };
  }
  for (const districtKey of liveDistrictKeys) {
    args.log(
      `publishDistricts: ${LIVE_DISTRICT_MARKER} ${districtKey} is skipped ${args.stage}: this run uploads nothing of it, and its published file stays as the Worker has it.`
    );
  }
  return { live, liveDistrictKeys, overridden: false, unchecked: false };
}

/**
 * What one season uploads once the skipped districts are known. The index is
 * this run's when nothing of the season is skipped, the carried one when some
 * districts are skipped and some are not, and none when every district is
 * skipped: then nothing of the season is uploaded at all.
 */
export function seasonUploadPlan(args: {
  /** The season's districts, in composed order. */
  readonly districtKeys: readonly string[];
  readonly skipped: ReadonlySet<string>;
}): {
  readonly publish: readonly string[];
  readonly skip: readonly string[];
  readonly index: "composed" | "carried" | "none";
} {
  const publish = args.districtKeys.filter((districtKey) => !args.skipped.has(districtKey));
  const skip = args.districtKeys.filter((districtKey) => args.skipped.has(districtKey));
  const index = skip.length === 0 ? "composed" : publish.length === 0 ? "none" : "carried";
  return { publish, skip, index };
}

/**
 * This run's index with each skipped district's row replaced by the published one. An
 * unreadable, missing or wrong index refuses the run before any upload. A skipped district
 * with no published row is left out.
 */
export async function carryPublishedIndex(args: {
  readonly bucket: string;
  /** `"v1/districts/2026.json"`. */
  readonly indexKey: string;
  readonly season: number;
  /** This run's index. */
  readonly composed: DistrictsIndexArtifact;
  readonly skipped: ReadonlySet<string>;
  readonly read: PublishedReader;
  readonly log: (line: string) => void;
}): Promise<DistrictsIndexArtifact> {
  const skippedHere = args.composed.districts.filter((row) => args.skipped.has(row.districtKey)).map((row) => row.districtKey);
  const refuse = (reason: string): DistrictPublishRefusedError =>
    new DistrictPublishRefusedError(
      `publishDistricts: refused before the first upload. Nothing was uploaded. This run skips ${skippedHere.length} ${LIVE_DISTRICT_MARKER}(s) of season ${args.season} ` +
        `and has to keep their rows from the published "${args.indexKey}", and ${reason}. ` +
        `Run this again once no district of that season is skipped, or pass --allow-live, which publishes them too.`
    );

  let body: string | null;
  try {
    body = await args.read(args.bucket, args.indexKey);
  } catch (cause) {
    // The message only: never the error object or a stack.
    throw refuse(`it could not be read: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  if (body === null) throw refuse("that object does not exist");

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(body);
  } catch {
    throw refuse("it is not a districts index");
  }
  const parsed = DistrictsIndexArtifactSchema.safeParse(parsedJson);
  if (!parsed.success) throw refuse("it is not a districts index");
  if (parsed.data.year !== args.season) throw refuse(`it is the districts index of year ${parsed.data.year}`);

  const publishedRows = new Map(parsed.data.districts.map((row) => [row.districtKey, row] as const));
  const kept: string[] = [];
  const missing: string[] = [];
  const districts: DistrictsIndexArtifact["districts"] = [];
  for (const row of args.composed.districts) {
    if (!args.skipped.has(row.districtKey)) {
      districts.push(row);
      continue;
    }
    const published = publishedRows.get(row.districtKey);
    if (published === undefined) {
      missing.push(row.districtKey);
      continue;
    }
    kept.push(row.districtKey);
    districts.push(published);
  }

  if (kept.length > 0) {
    args.log(`publishDistricts: "${args.indexKey}" keeps the published row of ${kept.length} ${LIVE_DISTRICT_MARKER}(s) this run skips: ${kept.join(", ")}.`);
  }
  for (const districtKey of missing) {
    args.log(`publishDistricts: ${LIVE_DISTRICT_MARKER} ${districtKey} has no row in the published "${args.indexKey}", so the index this run uploads leaves it out.`);
  }
  return DistrictsIndexArtifactSchema.parse({ ...args.composed, districts });
}

export interface CalendarWatchEvent {
  readonly eventKey: string;
  /** `probeWindowFor`'s own bounds. */
  readonly startMs: number;
  readonly endMs: number;
  /** `endMs + DISTRICT_AWARDS_WATCH_MS`. */
  readonly watchedUntilMs: number;
}

/**
 * Per district, the events whose calendar window plus 24 hours is open at the clock. The
 * window is `probeWindowFor`'s, asked with the clock moved back by the watch, as the
 * builder does. An event with no parsable start date has none.
 */
export function calendarWatchEventsAt(args: {
  readonly districts: readonly RunDistrict[];
  readonly nowMs: number;
  /** District keys the clock rule already listed. */
  readonly exclude?: ReadonlySet<string>;
}): Map<string, CalendarWatchEvent[]> {
  const watched = new Map<string, CalendarWatchEvent[]>();
  for (const district of args.districts) {
    if (args.exclude?.has(district.districtKey) === true) continue;
    const events: CalendarWatchEvent[] = [];
    for (const event of district.events) {
      if (event.startDate === null) continue;
      const probe = probeWindowFor(event.startDate, args.nowMs - DISTRICT_AWARDS_WATCH_MS);
      if (probe === undefined) continue;
      if (!(probe.startMs <= args.nowMs)) continue;
      events.push({ eventKey: event.eventKey, startMs: probe.startMs, endMs: probe.endMs, watchedUntilMs: probe.endMs + DISTRICT_AWARDS_WATCH_MS });
    }
    if (events.length > 0) watched.set(district.districtKey, events.sort((a, b) => byText(a.eventKey, b.eventKey)));
  }
  return watched;
}

/** The five numbers of an `eventPoints` row, in the order a lowered value is reported. */
export const EVIDENCE_POINT_CATEGORIES = ["qual", "alliance", "elim", "award", "total"] as const;

export interface LiveEvidence {
  readonly districtKey: string;
  readonly eventKey: string;
  readonly kind: "awardsPostedRaised" | "pointsLowered";
  /** `pointsLowered` only. */
  readonly teamKey?: string;
  /** `pointsLowered` only. */
  readonly category?: (typeof EVIDENCE_POINT_CATEGORIES)[number];
  /** The published value, rendered. */
  readonly published: string;
  /** This run's value, rendered. */
  readonly next: string;
}

type EvidencePointsRow = DistrictArtifact["teams"][number]["eventPoints"][number];

/** What one artifact says about one event, for the evidence rule only. */
interface EvidenceEventFacts {
  /** True when any row of the event carries a state block. */
  stateSeen: boolean;
  /** The fold of `awardsPosted`: true when any row of the event has it true. */
  awardsPosted: boolean;
  /** Each team's first `eventPoints` row at the event. Insertion order is the artifact's team order. */
  readonly rows: Map<string, EvidencePointsRow>;
}

/**
 * The facts of the given events. Restates the event fold of the district publish guard: a
 * flag is true when any `eventPoints` or `remainingEvents` row has it true, and a team's
 * first `eventPoints` row is its row. A test pins the two folds against each other.
 */
function evidenceFacts(artifact: DistrictArtifact, eventKeys: ReadonlySet<string>): Map<string, EvidenceEventFacts> {
  const byEvent = new Map<string, EvidenceEventFacts>();
  const factsFor = (eventKey: string): EvidenceEventFacts => {
    let facts = byEvent.get(eventKey);
    if (facts === undefined) {
      facts = { stateSeen: false, awardsPosted: false, rows: new Map() };
      byEvent.set(eventKey, facts);
    }
    return facts;
  };
  const fold = (facts: EvidenceEventFacts, state: EvidencePointsRow["state"]): void => {
    if (state === undefined) return;
    facts.stateSeen = true;
    if (state.awardsPosted) facts.awardsPosted = true;
  };
  for (const team of artifact.teams) {
    for (const row of team.eventPoints) {
      if (!eventKeys.has(row.eventKey)) continue;
      const facts = factsFor(row.eventKey);
      fold(facts, row.state);
      if (!facts.rows.has(team.teamKey)) facts.rows.set(team.teamKey, row);
    }
    for (const row of team.remainingEvents) {
      if (!eventKeys.has(row.eventKey)) continue;
      fold(factsFor(row.eventKey), row.state);
    }
  }
  return byEvent;
}

/**
 * What this run would write over the published artifact, for the given events only:
 * `awardsPosted` newly true (published false, no state, or no row), or a lower value in a
 * point row both hold. Rows only one side holds are not evidence.
 */
export function compareForLiveEvidence(published: DistrictArtifact, next: DistrictArtifact, eventKeys: ReadonlySet<string>): LiveEvidence[] {
  const publishedFacts = evidenceFacts(published, eventKeys);
  const nextFacts = evidenceFacts(next, eventKeys);
  const districtKey = next.districtKey;
  const evidence: LiveEvidence[] = [];

  for (const eventKey of [...eventKeys].sort(byText)) {
    const now = nextFacts.get(eventKey);
    // This run names no row of the event: it writes nothing there to compare.
    if (now === undefined) continue;
    const was = publishedFacts.get(eventKey);

    // The flag: true in this run and not true in the published file.
    if (now.awardsPosted && was?.awardsPosted !== true) {
      evidence.push({ districtKey, eventKey, kind: "awardsPostedRaised", published: was === undefined ? "no row" : was.stateSeen ? "false" : "no state", next: "true" });
    }

    // Lower points in a row both files hold.
    if (was === undefined) continue;
    for (const [teamKey, row] of now.rows) {
      const publishedRow = was.rows.get(teamKey);
      if (publishedRow === undefined) continue;
      for (const category of EVIDENCE_POINT_CATEGORIES) {
        if (row[category] < publishedRow[category]) {
          evidence.push({ districtKey, eventKey, kind: "pointsLowered", teamKey, category, published: String(publishedRow[category]), next: String(row[category]) });
        }
      }
    }
  }
  return evidence;
}

export interface LiveEvidenceCheck {
  readonly evidence: readonly LiveEvidence[];
  /** Distinct, sorted. */
  readonly evidenceDistrictKeys: readonly string[];
  /** `true` only in `enforce` mode with `allowLive` and evidence found. */
  readonly overridden: boolean;
}

/**
 * The evidence check: prints what it finds and returns it. It never throws. A published
 * body that is `null`, unread, not JSON or not a district artifact is not compared; the
 * publish guard has already reported on it.
 */
export function checkLiveEvidence(args: {
  readonly stage: string;
  readonly districts: readonly RunDistrict[];
  /** The clock reading of the clock pass this check follows. */
  readonly nowMs: number;
  /** Districts the clock rule listed: not looked at. */
  readonly alreadyListed: ReadonlySet<string>;
  /** This run's artifacts, as handed to the publish guard. */
  readonly details: ReadonlyArray<{ readonly key: string; readonly districtKey: string; readonly artifact: DistrictArtifact }>;
  /** What that guard read, by key. */
  readonly publishedBodies: ReadonlyMap<string, string | null>;
  readonly mode: "enforce" | "notice";
  readonly allowLive: boolean;
  readonly log: (line: string) => void;
}): LiveEvidenceCheck {
  const watched = calendarWatchEventsAt({ districts: args.districts, nowMs: args.nowMs, exclude: args.alreadyListed });
  const evidence: LiveEvidence[] = [];
  const lines: string[] = [];

  const details = [...args.details].sort((a, b) => byText(a.districtKey, b.districtKey));
  for (const detail of details) {
    const events = watched.get(detail.districtKey);
    if (events === undefined) continue;
    const body = args.publishedBodies.get(detail.key);
    if (body === undefined || body === null) continue;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(body);
    } catch {
      continue;
    }
    const parsed = DistrictArtifactSchema.safeParse(parsedJson);
    if (!parsed.success) continue;

    const found = compareForLiveEvidence(parsed.data, detail.artifact, new Set(events.map((event) => event.eventKey)));
    if (found.length === 0) continue;
    evidence.push(...found);
    // `events` is sorted by key, which is the order the evidence came in.
    for (const event of events) {
      const where =
        `publishDistricts: ${LIVE_DISTRICT_MARKER} ${detail.districtKey}: event ${event.eventKey} is outside the window from its match times and the 24 hours after it, and still inside its calendar window plus 24 hours, ` +
        `until ${instant(event.watchedUntilMs)}, so the Worker may still be watching it.`;
      const atEvent = found.filter((entry) => entry.eventKey === event.eventKey);
      if (atEvent.some((entry) => entry.kind === "awardsPostedRaised")) {
        lines.push(`${where} This run would write awards posted true, and the published file does not hold it true.`);
      }
      const lowered = atEvent.filter((entry) => entry.kind === "pointsLowered");
      const first = lowered[0];
      if (first !== undefined) {
        lines.push(
          `${where} This run would write ${lowered.length} point value(s) lower than the published file holds. ` +
            `The first: team ${first.teamKey ?? "unknown"}, ${first.category ?? "unknown"}, published ${first.published}, this run ${first.next}.`
        );
      }
    }
  }

  const evidenceDistrictKeys = [...new Set(evidence.map((entry) => entry.districtKey))].sort(byText);
  if (evidence.length === 0) return { evidence, evidenceDistrictKeys, overridden: false };

  for (const line of lines) args.log(line);
  if (args.mode === "notice") {
    args.log(
      `publishDistricts: --dry-run uploads nothing, so this is a notice. A run that uploads would skip the ${evidenceDistrictKeys.length} ${LIVE_DISTRICT_MARKER}(s) listed above on evidence, unless --allow-live is given.`
    );
    return { evidence, evidenceDistrictKeys, overridden: false };
  }
  if (args.allowLive) {
    args.log(`publishDistricts: --allow-live was given, so this run publishes the ${evidenceDistrictKeys.length} ${LIVE_DISTRICT_MARKER}(s) listed above too.`);
    return { evidence, evidenceDistrictKeys, overridden: true };
  }
  for (const districtKey of evidenceDistrictKeys) {
    args.log(
      `publishDistricts: ${LIVE_DISTRICT_MARKER} ${districtKey} is skipped ${args.stage} on evidence: this run uploads nothing of it, and its published file stays as the Worker has it.`
    );
  }
  return { evidence, evidenceDistrictKeys, overridden: false };
}
