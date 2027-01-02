/**
 * Every string the Locks tabs print. The definitions and legend keys are pinned
 * character for character by a test. Methodology prose lives elsewhere, in
 * `components/methodology/districtLedgerContent.ts`.
 */
import type { DistrictPlayoffFinishId } from "../../../../../packages/client/locks/districtLedgerOutcomes.js";

/** The tab's label and test id root. */
export const DISTRICT_LEDGER_TAB_LABEL = "District Locks";

/** Column labels in render order. The header renders from this tuple. */
export const DISTRICT_LEDGER_COLUMN_LABELS = [
  "Team",
  "Status",
  "Season total",
  "Event",
  "Event total",
  "Qualification",
  "Alliance pick",
  "Playoffs",
  "Awards",
] as const;

/**
 * TBA's district event naming: district code, "District", optional dash, the
 * name, "Event", optional "#N", optional "presented by <sponsor>". Only a name
 * matching the whole template is shortened; anything else prints verbatim.
 */
const DISTRICT_EVENT_NAME_TEMPLATE = /^[A-Za-z]{2,6} District (?:- )?(.+?) Event( #\d+)?(?: presented by .+)?$/;

export function districtLedgerShortEventName(eventName: string): string {
  const match = DISTRICT_EVENT_NAME_TEMPLATE.exec(eventName);
  if (match === null) return eventName;
  return `${match[1]!}${match[2] ?? ""}`;
}

/** The event name in the milestone picker. A championship prints "DCMP", a division "DCMP <division>". */
export function locksPickerEventName(eventName: string, isDcmp: boolean): string {
  if (!isDcmp) return districtLedgerShortEventName(eventName);
  const division = / - ([^-]+?) Division$/.exec(eventName);
  return division === null ? "DCMP" : `DCMP ${division[1]!.trim()}`;
}

/** The stage word the Event cell prints beside the name and week. */
export const DISTRICT_LEDGER_STAGE_WORDS = {
  unstarted: "not started",
  quals: "qualification matches on now",
  selection: "alliances being picked",
  playoffs: "playoffs on now",
  awards: "awards to come",
  done: "finished",
} as const;

/** A cell with no distribution. Never a made up zero. */
export const DISTRICT_LEDGER_UNAVAILABLE_CELL = "not available";

/**
 * A cell whose data or run is still loading. Same word as
 * `CHAMP_LEDGER_CUTOFF_PENDING_FIGURE` (declared later, so a literal here); a
 * test pins the two equal.
 */
export const DISTRICT_LEDGER_PENDING_CELL = "pending";

/** Prefix of a range line. "likely" is the 10th to 90th percentile of runs. */
export const DISTRICT_LEDGER_LIKELY_PREFIX = "likely";

/**
 * Playoffs cell of a team on no alliance once selection is final. The cell stays
 * blue because a backup robot call can still pay it playoff points.
 */
export const DISTRICT_LEDGER_NOT_PICKED_WORDS = { bold: "not picked", small: "backup call only" } as const;

/** The label beside the event menu, and the two pills. */
export const LOCKS_PICKER_EVENT_LABEL = "Event";
export const LOCKS_PICKER_SEASON_START = "Season start";
export const LOCKS_PICKER_LIVE = "Live";
/** The word above the red line that marks where a live event is. */
export const LOCKS_PICKER_NOW_MARK = "now";
/** The two arrow buttons' accessible names. */
export const LOCKS_PICKER_PREV_LABEL = "Previous milestone";
export const LOCKS_PICKER_NEXT_LABEL = "Next milestone";
/** The Next text at the end of the walk. */
export const LOCKS_PICKER_THIS_IS_LIVE = "This is live";

/** The stepper's group row: each label and its grid column span over the thirteen stops. */
export const DISTRICT_LEDGER_MILESTONE_GROUPS: readonly { readonly label: string; readonly from: number; readonly to: number }[] = [
  { label: "Schedule", from: 1, to: 2 },
  { label: "Qualification", from: 2, to: 6 },
  { label: "Alliances", from: 6, to: 7 },
  { label: "Playoffs", from: 7, to: 13 },
  { label: "Awards", from: 13, to: 14 },
];

/** The short word under each stop, keyed by milestone, in stop order. `playoffs` is the Finals stop. */
export const DISTRICT_LEDGER_MILESTONE_SUB_WORDS = {
  schedule: "Released",
  q1: "¼ played",
  q2: "½ played",
  q3: "¾ played",
  qualsDone: "All played",
  alliance: "Picked",
  round1: "Round 1",
  round2: "Round 2",
  round3: "Round 3",
  round4: "Round 4",
  round5: "Round 5",
  playoffs: "Finals",
  awards: "Given",
} as const;

/**
 * Shorter sub words for phone width, where a column is about 24px. The three
 * stops that sit alone under their group say so in a word, because a phone has
 * no room for a one stop group's label. Titles and accessible names keep the
 * long words.
 */
export const DISTRICT_LEDGER_MILESTONE_NARROW_SUB_WORDS: Partial<Record<keyof typeof DISTRICT_LEDGER_MILESTONE_SUB_WORDS, string>> = {
  schedule: "Start",
  q1: "¼",
  q2: "½",
  q3: "¾",
  qualsDone: "All",
  alliance: "Pick",
  round1: "R1",
  round2: "R2",
  round3: "R3",
  round4: "R4",
  round5: "R5",
  playoffs: "F",
  awards: "Done",
};

/** The long form of each stop, used in its title and its accessible name, in stop order. */
export const DISTRICT_LEDGER_MILESTONE_LONG_WORDS = {
  schedule: "schedule released",
  q1: "quals ¼ done",
  q2: "quals ½ done",
  q3: "quals ¾ done",
  qualsDone: "quals done",
  alliance: "alliance selection done",
  round1: "round 1 done",
  round2: "round 2 done",
  round3: "round 3 done",
  round4: "round 4 done",
  round5: "round 5 done",
  playoffs: "finals done",
  awards: "awards done",
} as const;

type LocksPickerMilestoneKey = keyof typeof DISTRICT_LEDGER_MILESTONE_LONG_WORDS;

/** A milestone's title: `Belleville · Quals ¼ done`. */
export function locksPickerMilestoneTitle(eventName: string, key: LocksPickerMilestoneKey): string {
  const long = DISTRICT_LEDGER_MILESTONE_LONG_WORDS[key];
  return `${eventName} · ${long[0]!.toUpperCase()}${long.slice(1)}`;
}

/** A stop's accessible name, with the not-played suffix on a stop that has not happened. */
export function locksPickerStopLabel(eventName: string, key: LocksPickerMilestoneKey, happened: boolean): string {
  return `${eventName} ${DISTRICT_LEDGER_MILESTONE_LONG_WORDS[key]}${happened ? "" : ", not played yet"}`;
}

/** The text beside the arrows: where the next arrow lands, or the end of the walk. */
export function locksPickerNextText(nextTitle: string | undefined): string {
  return nextTitle === undefined ? LOCKS_PICKER_THIS_IS_LIVE : `Next: ${nextTitle}`;
}

/** The three words an event menu group carries after its week. */
export const LOCKS_PICKER_GROUP_STATUS_WORDS = { done: "done", live: "live", up: "not played yet" } as const;

/** The event menu's group label. TBA weeks are zero based and print one based. */
export function locksPickerGroupLabel(group: { readonly week: number | null; readonly isDcmp: boolean }, status: keyof typeof LOCKS_PICKER_GROUP_STATUS_WORDS): string {
  const head = group.isDcmp ? "DCMP" : group.week === null ? "Week not published" : `Week ${String(group.week + 1)}`;
  return `${head} · ${LOCKS_PICKER_GROUP_STATUS_WORDS[status]}`;
}

/** The timeline card's title. */
export const LOCKS_PICKER_TITLE = "Timeline";
/** The one button that opens and closes the rewind on a phone. */
export const LOCKS_PICKER_OPEN_LABEL = "Rewind";
export const LOCKS_PICKER_CLOSE_LABEL = "Close";
export const LOCKS_PICKER_WEEK_LABEL = "Week";
/** An event whose awards are done, in the Event row. */
export const LOCKS_PICKER_FINISHED = "finished";

/** A week button's name. */
export function locksPickerWeekName(group: { readonly week: number | null; readonly isDcmp: boolean }): string {
  return group.isDcmp ? "State champs" : group.week === null ? "Week not published" : `Week ${String(group.week + 1)}`;
}

/** Under a week's name: how many events it holds and whether they are done, on now or still to come. */
export function locksPickerWeekSub(eventCount: number, status: keyof typeof LOCKS_PICKER_GROUP_STATUS_WORDS): string {
  return `${String(eventCount)} ${eventCount === 1 ? "event" : "events"} · ${status === "live" ? "on now" : LOCKS_PICKER_GROUP_STATUS_WORDS[status]}`;
}

/** The sentence that says in words which moment the page is showing. */
export const LOCKS_PICKER_READOUT_START = "Showing the start of the season, before any event.";
export const LOCKS_PICKER_READOUT_LIVE = "Showing the season as it is now.";
export function locksPickerReadout(title: string | undefined): string {
  return title === undefined ? "Showing an earlier moment in the season." : `Showing the season as it stood at: ${title}.`;
}

/** The other events that were part way through at the chosen moment. */
export function locksPickerAlsoThen(entries: readonly { readonly name: string; readonly reached: string }[]): string {
  return `Also at that moment: ${entries.map((entry) => `${entry.name} (${entry.reached})`).join(", ")}.`;
}

/** One event menu option: the event's name, marked when it is live. */
export function locksPickerOptionLabel(eventName: string, live: boolean): string {
  return live ? `${eventName} (live)` : eventName;
}

/** The caption under the stepper for an event that has not started. */
export function locksPickerUpCaption(eventName: string): string {
  return `${eventName} has not started. Its milestones open as they happen.`;
}

/** The caption under the stepper for a live event. */
export function locksPickerLiveCaption(eventName: string): string {
  return `${eventName} is live. Milestones past the red line have not happened yet; use Live for the current state.`;
}

/** The Locks run progress bar's accessible name. */
export const DISTRICT_LEDGER_RUN_PROGRESS_LABEL = "Simulation progress";

/** The bar's spoken value. */
export function districtLedgerRunProgressText(completed: number, total: number): string {
  return `${String(completed)} of ${String(total)} ${total === 1 ? "event" : "events"} simulated`;
}

/**
 * The cutoff's labels, shared by the stat line and the dashed rules.
 * `predictedDistrictOnly`: the champ totals are district season only.
 * `settled`: every team in the pool is done.
 */
export const DISTRICT_LEDGER_CUTOFF_LABELS = {
  predicted: "Predicted cutoff",
  predictedDistrictOnly: "Predicted cutoff (district only)",
  settled: "Cutoff",
  capacityUnknown: "Capacity not published",
} as const;

/** The cutoff figure. A tilde marks a prediction; a settled figure has none. */
export function districtLedgerCutoffFigure(points: number, isFinal: boolean): string {
  const figure = String(Math.round(points));
  return isFinal ? figure : `~${figure}`;
}

/**
 * The cutoff's 10th to 90th percentile range in whole numbers, or `undefined`
 * where both ends round to the same number. Never the plus minus sign: that is
 * reserved for one standard deviation.
 */
export function districtLedgerCutoffLikelyText(p10: number, p90: number): string | undefined {
  const low = Math.round(p10);
  const high = Math.round(p90);
  if (low === high) return undefined;
  return `${DISTRICT_LEDGER_LIKELY_PREFIX} ${String(low)}–${String(high)}`;
}

/** The predicted cutoff as the stat line prints it: the likely range in words, with no single figure beside it. */
export function districtLedgerCutoffRange(p10: number, p90: number): string {
  return `${String(Math.round(p10))} to ${String(Math.round(p90))} points`;
}

/**
 * Printed beside every predicted cutoff. A reader must not take a predicted
 * cutoff as a total that is safe to reach: only the Locked status is proven.
 * Beside a range it also says, once, what the range is.
 */
export const DISTRICT_LEDGER_CUTOFF_WARNING = "The cutoff can move. Only Locked is a guarantee.";
export const DISTRICT_LEDGER_CUTOFF_RANGE_WARNING = `8 of 10 runs land in this range. ${DISTRICT_LEDGER_CUTOFF_WARNING}`;

/** The words on the dashed band that marks the cutoff among the open teams. They never name one total as enough. */
export function districtLedgerCutoffBandWords(low: number, high: number): { readonly lead: string; readonly rest: string } {
  return { lead: "The cutoff is likely to land here.", rest: low === high ? "" : ` 8 of 10 runs put it between ${String(low)} and ${String(high)} points.` };
}

/** What a plain number and a blue number mean, printed once above the table while a blue number is on screen. */
export const DISTRICT_LEDGER_KEY = {
  final: "A plain number is earned and final.",
  open: "A blue number is our guess: the range 8 of 10 runs land in.",
  openHintWide: "Click it to see how it could turn out.",
  openHintPhone: "Tap a team to see how it could turn out.",
} as const;

/** The three groups a reader sorts teams into, as the counts above the table name them. */
export const LOCKS_GROUP_LABELS = { locked: "Locked", open: "Still open", out: "Out" } as const;

/** Beside the Locked count when the real field is bigger than the published places. The two numbers count different things, so they are never printed as one fraction. */
export function locksFieldOverCapacityNote(capacity: number): string {
  return `${String(capacity)} places were published`;
}

/** A blue cell's top line: where 8 of 10 runs land, as whole points, or one number where both ends round to it. Never below zero. */
export function districtLedgerRangeWords(p10: number, p90: number): string {
  const low = Math.round(Math.max(0, p10));
  const high = Math.round(Math.max(0, p90));
  return low === high ? String(low) : `${String(low)} to ${String(high)}`;
}

/** Under the 0 of a team that is on no alliance once selection is final. */
export const DISTRICT_LEDGER_NOT_PICKED_LINE = "not picked, backup only";

/** Under the 0 of an Alliance pick cell once the alliances are announced and the team is on none. */
export const DISTRICT_LEDGER_NOT_PICKED_ALLIANCE_LINE = "not picked";

/** The empty state when the team search matches nothing. */
export const DISTRICT_LEDGER_NO_MATCHES = "No team matches that number.";

/**
 * The status words, in chip row order. The data status `eliminated` is never
 * printed. "Out of range" refers to the median projection, not elimination.
 */
export const DISTRICT_LEDGER_STATUS_LABELS = {
  prequalified: "Prequalified",
  locked: "Locked",
  inRange: "In range",
  outOfRange: "Out of range",
  lockedOut: "Out",
} as const;
/** A team locked by an award: a note on one status, not a second status. */
/** The variant a team locked BY AN AWARD renders — a note on one status, never a second status. */
export const DISTRICT_LEDGER_LOCKED_AWARD_LABEL = "Locked · award";

/**
 * Kept out of `DISTRICT_LEDGER_STATUS_LABELS` because tests iterate that record.
 * Shown only on the Live view once the championship has started.
 */
export const DISTRICT_LEDGER_DECLINED_LABEL = "Declined";

/**
 * Limits on a printed chance. Never 100: a slot can still move by decline,
 * waitlist or wildcard. Under 5 is not printed as a number, because it reads as
 * a verdict.
 */
export const DISTRICT_LEDGER_CHANCE_CEILING_PERCENT = 99;
export const DISTRICT_LEDGER_CHANCE_FLOOR_PERCENT = 5;

/** What a chance below the floor prints instead of a number. */
export const DISTRICT_LEDGER_CHANCE_BELOW_FLOOR = "<5% chance";

/** The line under an In range or Out of range chip, from a chance in `[0, 1]`. */
export function districtLedgerChanceLine(chance: number): string {
  // Floor test before rounding, or 4.9% would print as 5.
  if (chance * 100 < DISTRICT_LEDGER_CHANCE_FLOOR_PERCENT) return DISTRICT_LEDGER_CHANCE_BELOW_FLOOR;
  // Clamp the printed value: what is forbidden is a printed 100.
  const percent = Math.min(Math.round(chance * 100), DISTRICT_LEDGER_CHANCE_CEILING_PERCENT);
  return `${String(percent)}% chance`;
}

/** What a team renders when TBA published no capacity for this district-year — plain text, no chip. */
export const DISTRICT_LEDGER_CAPACITY_NOT_PUBLISHED = "Capacity not published";

/** The drawer's two plot labels, used as their accessible names. */
export const DISTRICT_LEDGER_DRAWER_CELL_PLOT_LABEL = "Points for this category";
export const DISTRICT_LEDGER_DRAWER_GRAND_PLOT_LABEL = "Grand total district points";

/** Named outcomes the Playoffs and Awards drawers list instead of a histogram, since each value has a name. */
export const DISTRICT_LEDGER_PLAYOFF_OUTCOME_LABELS = {
  winner: "Wins the event",
  finalist: "Finalist",
  third: "Third place",
  fourth: "Fourth place",
  none: "Out before the top four",
  notPicked: "Not picked",
} as const;

/** Labels for the five finishes a Playoffs best guess can name. */
export const DISTRICT_LEDGER_PLAYOFF_FINISH_LABELS: Readonly<Record<DistrictPlayoffFinishId, string>> = {
  first: DISTRICT_LEDGER_PLAYOFF_OUTCOME_LABELS.winner,
  second: DISTRICT_LEDGER_PLAYOFF_OUTCOME_LABELS.finalist,
  thirdOrFourth: "Third or fourth place",
  fifthToEighth: DISTRICT_LEDGER_PLAYOFF_OUTCOME_LABELS.none,
  notPicked: DISTRICT_LEDGER_PLAYOFF_OUTCOME_LABELS.notPicked,
};

/** `judged` is any other team award that pays points. Its label matches the methodology pages. */
export const DISTRICT_LEDGER_AWARD_OUTCOME_LABELS = {
  impact: "Impact",
  rookieAllStar: "Rookie All Star",
  engineeringInspiration: "Engineering Inspiration",
  judged: "Other team award",
  none: "No award",
} as const;

/** The two outcome lists' headings, and the accessible name of each list. */
export const DISTRICT_LEDGER_OUTCOME_LIST_LABELS = {
  elim: "Playoff outcomes",
  award: "Award outcomes",
  alliance: "Alliance selection outcomes",
} as const;

/**
 * One outcome row's chance: `0%` when no run produced it, `<1%` under a half
 * percent, else the whole percent capped at 99. Unlike
 * `districtLedgerChanceLine` there is no 5% floor, because these rows are parts
 * of one distribution.
 */
export function districtLedgerOutcomeChance(chance: number): string {
  if (chance <= 0) return "0%";
  if (chance < 0.005) return "<1%";
  return districtLedgerCellChance(chance);
}

/** Rookie bonus line: 10 points in a team's first season, 5 in its second, added once. */
export function districtLedgerRookieBonusLine(points: number): string {
  return `+${String(points)} rookie bonus`;
}

/** The conservatism caveat, shared with the champ ledger. */
export const DISTRICT_LEDGER_CAVEAT =
  "A Locked verdict is a guarantee. A team that is not Locked has not been eliminated: declines, waitlist movement and wildcard slots can only ever help a team's chances, never hurt them.";

/** Explains grey and blue numbers, on the tab that predicts. */
export const DISTRICT_LEDGER_PROVENANCE =
  "Grey numbers are TBA's own. Every blue number is a prediction from this site's own simulation.";

/**
 * The likelier route in an open Alliance selection cell, for example
 * `60% captain` over `pays 9 to 16`.
 */
export const DISTRICT_LEDGER_SELECTION_ROUTE_WORDS = {
  captain: { bold: "captain" },
  picked: { bold: "picked" },
} as const;

/** The route names the settled line uses. A table, so "first pick" is never assembled from a slot number at a call site. */
export const DISTRICT_LEDGER_SELECTION_ROUTE_NAMES = {
  captain: "captain",
  firstPick: "first pick",
  secondPick: "second pick",
  backup: "backup robot",
  notSelected: "not selected",
} as const;

/**
 * The settled line once alliances are announced: the route and alliance. A fixed
 * ranking alone never prints it, because picks are still drawn then.
 */
export function districtLedgerSelectionSettledLine(
  route: keyof typeof DISTRICT_LEDGER_SELECTION_ROUTE_NAMES,
  allianceNumber: number
): string {
  return `${DISTRICT_LEDGER_SELECTION_ROUTE_NAMES[route]}, alliance ${String(allianceNumber)}`;
}

/** The Alliance selection outcome list's row labels. Sentence case, like the other two lists'. */
export const DISTRICT_LEDGER_SELECTION_OUTCOME_LABELS = {
  captain: "Captain",
  firstPick: "First pick",
  secondPick: "Second pick",
  backup: "Backup robot",
  notSelected: "Not selected",
} as const;

/**
 * An outcome row's points. "to" rather than a dash, which on this tab means a
 * percentile range.
 */
export function districtLedgerOutcomePointsRange(minPoints: number, maxPoints: number): string {
  const low = Math.round(minPoints);
  const high = Math.round(maxPoints);
  return low === high ? String(low) : `${String(low)} to ${String(high)}`;
}

/** The word an open cell's small line starts with: what its headline outcome pays. */
export const DISTRICT_LEDGER_PAYS_PREFIX = "pays";

/** The finish each best guess names, in the cell's lower case words. */
export const DISTRICT_LEDGER_PLAYOFF_FINISH_WORDS: Readonly<Record<DistrictPlayoffFinishId, string>> = {
  first: "1st",
  second: "2nd",
  thirdOrFourth: "3rd or 4th",
  fifthToEighth: "5th to 8th",
  notPicked: DISTRICT_LEDGER_NOT_PICKED_WORDS.bold,
};

/** A chance as runs out of 100. Shared so the cell and drawer headline always agree. */
export function districtLedgerOutcomeRunCount(chance: number): number {
  return Math.round(100 * chance);
}

/**
 * A grey final cell's figure. `up to` marks a decided playoff value TBA has not
 * posted yet. No tilde, since it is not a prediction.
 */
export function districtLedgerFinalFigure(earned: number, upTo: boolean): string {
  const figure = String(Math.round(earned));
  return upTo ? `up to ${figure}` : figure;
}

/** An open cell's chance: whole percent capped at 99, no tilde, no floor. */
export function districtLedgerCellChance(chance: number): string {
  const percent = Math.min(Math.round(chance * 100), DISTRICT_LEDGER_CHANCE_CEILING_PERCENT);
  return `${String(Math.max(0, percent))}%`;
}

// Champ Locks tab. Chips, legend and drawer vocabulary are shared with the district tier.

/** The champ tab's label. Its URL id is `champ-locks`. */
export const CHAMP_LEDGER_TAB_LABEL = "Champ Locks";

/** The count beside each Locks tab label: published places already held by Locked teams. */
export function locksTabSlotsText(locked: number, slots: number | null): string {
  if (slots === null) return `${String(locked)} locked`;
  return `${String(locked)} of ${String(slots)} places locked`;
}

/** Champ column labels. "Source" and "Subtotal" because each row sums events. */
export const CHAMP_LEDGER_COLUMN_LABELS = [
  "Team",
  "Status",
  "Season total",
  "Source",
  "Subtotal",
  "Qualification",
  "Alliance pick",
  "Playoffs",
  "Awards",
] as const;

/** The two row labels, in the fixed order the table renders them. */
export const CHAMP_LEDGER_ROW_LABELS = { district: "District points", dcmp: "DCMP points" } as const;

/** The DCMP winning alliance also qualifies for the FIRST Championship. */
export const CHAMP_LEDGER_LOCKED_WINNER_LABEL = "Locked · winner";

/** The DCMP row's small line for a team the field has left out. */
export const CHAMP_LEDGER_NOT_IN_FIELD_LINE = "not in the field";

/** DCMP small line for a team outside the simulated Locked plus In range field. */
export const CHAMP_LEDGER_OUT_OF_RANGE_LINE = "outside the simulated field";

/** Em dash, meaning only "not in the field". Built from its code point. */
export const CHAMP_LEDGER_NOT_IN_FIELD_CELL = String.fromCharCode(0x2014);

/**
 * DCMP cell before there is any field to price. Teams register for the District
 * Championship only after qualifying, so for most of the season the district
 * data names no DCMP at all. Differs from the em dash ("not in the field") and
 * "not available" (a prediction refused).
 */
export const CHAMP_LEDGER_NOT_YET_PRICED_CELL = "not yet priced";

/** DCMP cell for a team outside the simulated field (Locked plus In range teams). */
export const CHAMP_LEDGER_OUT_OF_RANGE_CELL = "out of range";

/** Grand total small line when the figure holds district points only. */
export const CHAMP_LEDGER_DISTRICT_ONLY_LINE = "district only";

/** The chance of being in the DCMP field, with the same limits as `districtLedgerChanceLine`. */
export function champLedgerFieldChanceLine(chance: number): string {
  if (chance * 100 < DISTRICT_LEDGER_CHANCE_FLOOR_PERCENT) return `<${String(DISTRICT_LEDGER_CHANCE_FLOOR_PERCENT)}% to be there`;
  const percent = Math.min(Math.round(chance * 100), DISTRICT_LEDGER_CHANCE_CEILING_PERCENT);
  return `${String(percent)}% to be there`;
}

/** One source event on the District points row. */
export interface ChampLedgerSourceEntry {
  readonly eventName: string;
  readonly week: number | null;
  readonly stage: keyof typeof DISTRICT_LEDGER_STAGE_WORDS;
}

/** The District points row's small line: each event's short name, one based week and stage. */
export function champLedgerDistrictSourceLine(entries: readonly ChampLedgerSourceEntry[]): string {
  return entries
    .map((entry) => {
      const name = districtLedgerShortEventName(entry.eventName);
      const week = entry.week === null ? "" : ` Wk ${String(entry.week + 1)}`;
      return `${name}${week} · ${DISTRICT_LEDGER_STAGE_WORDS[entry.stage]}`;
    })
    .join(" · ");
}

/** DCMP row line: week and stage only. The name is in the row label and too long for phones. */
export function champLedgerDcmpStageLine(entry: { readonly week: number | null; readonly stage: keyof typeof DISTRICT_LEDGER_STAGE_WORDS }): string {
  const word = DISTRICT_LEDGER_STAGE_WORDS[entry.stage];
  return entry.week === null ? word : `Wk ${String(entry.week + 1)} · ${word}`;
}

// Simulated champ cutoff. The District Locks tab reads these too.

/** Chips withheld while the line is computing, or where none can be drawn. */
export const CHAMP_LEDGER_RANGE_CALL_LABELS = {
  pending: "Pending",
  noCall: "No call",
} as const;

/** The withheld chips' accessible descriptions. */
export const CHAMP_LEDGER_RANGE_PENDING_DESCRIPTION =
  "The simulated cutoff is still running, so this team is not yet called in or out of range.";

/** Each final refusal, lower case so the stat line or chip description can carry it. */
export const CHAMP_LEDGER_NO_CALL_REASONS = {
  noHistoryTable: "no earlier season to estimate the District Championship from",
  unpricedDcmp: "a team in the District Championship field has no priced championship points",
  noFieldChance: "a team's chance of reaching the District Championship could not be computed",
  runRefused: "the championship run could not be built at this position",
  teamsExcluded: "a team's grand total could not be built, so the run would rank a smaller field",
  noLine: "no run left a place on points to read a cutoff at",
  workerError: "the simulation did not finish in this browser",
} as const;

/** The No call chip's accessible description: what it means, then why. */
export function champLedgerNoCallDescription(reason: keyof typeof CHAMP_LEDGER_NO_CALL_REASONS): string {
  return `No predicted cutoff can be drawn at this position: ${CHAMP_LEDGER_NO_CALL_REASONS[reason]}.`;
}

/** The stat line's figure while the simulated line is still being computed: a word, never a number. */
export const CHAMP_LEDGER_CUTOFF_PENDING_FIGURE = "pending";

/** DCMP small line when points come from past championship fields, not from a roster. */
export const CHAMP_LEDGER_ESTIMATED_DCMP_LINE = "estimated from past District Championships";

// The verdict drawer that a blue cell opens.
// No dash characters, except the en dash inside a numeric range.

/** The note under the tiles: what "likely" means. */
export const DISTRICT_LEDGER_VERDICT_NOTE = "A range is where 8 of 10 runs land.";

/** The figure tiles' labels. */
export const DISTRICT_LEDGER_VERDICT_TILE_LABELS = {
  median: "middle",
  likely: "8 of 10 runs",
  cutoff: "cutoff",
  mostLikely: "most likely",
  chanceOfPoints: "chance of points",
} as const;

/** Playoffs tile label. Not "most likely", since not picked can be likelier than the best guess. */
export const DISTRICT_LEDGER_VERDICT_PLAYOFF_TILE_LABEL = "best guess";

/** The histogram legend's five keys. The cutoff and zone keys print only where their mark is drawn. */
export const DISTRICT_LEDGER_VERDICT_LEGEND = {
  bars: "how often each total came up",
  band: "8 of 10 runs land here",
  tick: "middle",
  cutoff: "cutoff",
  zone: "where the cutoff lands in 8 of 10 runs",
} as const;

/** The cutoff tile's value where there is no figure. */
export const DISTRICT_LEDGER_VERDICT_CUTOFF_TILE_WORDS = {
  capacityUnknown: "not published",
  absent: "none",
} as const;

/** The eyebrow's cell titles, each equal to its column label. */
export const DISTRICT_LEDGER_VERDICT_CELL_TITLES = {
  grandTotal: "Season total",
  eventTotal: "Event total",
  qual: "Qualification",
  alliance: "Alliance pick",
  elim: "Playoffs",
  award: "Awards",
} as const;

/** The Champ tab's two subtotal titles: both can be open at once, so the eyebrow names which. */
export const CHAMP_LEDGER_VERDICT_SUBTOTAL_TITLES = {
  district: "District subtotal",
  dcmp: "DCMP subtotal",
} as const;

/** The noun a likely headline names its points by. */
export const DISTRICT_LEDGER_VERDICT_POINT_NOUNS = {
  grandTotal: "grand total",
  qual: "qualification",
  alliance: "alliance selection",
  elim: "playoff",
  award: "award",
  district: "district",
  dcmp: "DCMP",
} as const;

/** Short chip words for the categories in a subtotal's source line. */
export const DISTRICT_LEDGER_VERDICT_CHIP_LABELS = {
  qual: "Quals",
  alliance: "Alliance",
  elim: "Playoffs",
  award: "Awards",
} as const;

/** The Champ grand total's source line words. */
export const CHAMP_LEDGER_VERDICT_SOURCE_WORDS = {
  districtEarned: "earned at district events",
  districtPredicted: "predicted at district events",
  dcmpEarned: "earned at the DCMP",
  dcmpPredicted: "predicted at the DCMP",
  districtOnly: "district points only",
} as const;

/** What a grand total headline answers with. `open`: neither a chance nor a guarantee to print. */
export type LedgerGrandVerdict =
  | { readonly kind: "chance"; readonly chance: number }
  | { readonly kind: "qualified" | "lockedOut" | "declined" | "pending" | "noCall" | "open" };

/** A chance as runs out of 100, with the same floor and ceiling as the status chance line. */
export function districtLedgerVerdictRuns(chance: number): string {
  if (chance * 100 < DISTRICT_LEDGER_CHANCE_FLOOR_PERCENT) return `fewer than ${String(DISTRICT_LEDGER_CHANCE_FLOOR_PERCENT)}`;
  return String(Math.min(Math.round(chance * 100), DISTRICT_LEDGER_CHANCE_CEILING_PERCENT));
}

/** The middle tile: a whole number, never below zero. */
export function districtLedgerVerdictMedian(p50: number): string {
  return String(Math.round(Math.max(0, p50)));
}

/** The likely tile: whole numbers with an en dash, never below zero. */
export function districtLedgerVerdictLikelyRange(p10: number, p90: number): string {
  return districtLedgerRangeWords(p10, p90);
}

/** A likely headline over one noun's points. */
export function districtLedgerVerdictLikelyHeadline(p10: number, p90: number, noun: string): string {
  return `Likely ${districtLedgerVerdictLikelyRange(p10, p90)} ${noun} points.`;
}

/** The grand total's headline. */
export function districtLedgerVerdictGrandHeadline(verdict: LedgerGrandVerdict, p10: number, p90: number): string {
  switch (verdict.kind) {
    case "chance":
      return `Qualifies in ${districtLedgerVerdictRuns(verdict.chance)} of 100 runs.`;
    case "qualified":
      return "Already qualified.";
    case "lockedOut":
      return "Cannot qualify on points.";
    case "declined":
      return "Earned a place and is not in the field.";
    case "pending":
      return "Chance still being simulated.";
    case "noCall":
      return "No call at this position.";
    case "open":
      return districtLedgerVerdictLikelyHeadline(p10, p90, DISTRICT_LEDGER_VERDICT_POINT_NOUNS.grandTotal);
  }
}

/** The District tab's event total headline, naming the event by its short name. */
export function districtLedgerVerdictEventTotalHeadline(p10: number, p90: number, eventName: string): string {
  return `Likely ${districtLedgerVerdictLikelyRange(p10, p90)} points at ${districtLedgerShortEventName(eventName)}.`;
}

/** The DCMP subtotal's headline while a team's place in the field is still open. */
export function districtLedgerVerdictFieldHeadline(fieldChance: number, p50: number): string {
  return `In the field in ${districtLedgerVerdictRuns(fieldChance)} of 100 runs, and about ${String(Math.round(Math.max(0, p50)))} points if there.`;
}

/** The Qualification headline where the median sits at the cap. */
export function districtLedgerVerdictCapHeadline(ceiling: number, massAtCeiling: number): string {
  return `Finishes quals at the ${String(ceiling)} point cap in ${String(Math.round(100 * massAtCeiling))} of 100 runs.`;
}

/** An outcome cell's headline: the likeliest outcome, unclamped, because the rows are counts. */
export function districtLedgerVerdictOutcomeHeadline(label: string, chance: number): string {
  return `${label} in ${String(districtLedgerOutcomeRunCount(chance))} of 100 runs.`;
}

/** The chance of points tile. */
export function districtLedgerVerdictChanceOfPoints(chance: number): string {
  return districtLedgerCellChance(chance);
}

/** The eyebrow: the cell's title, then the team. */
export function districtLedgerVerdictEyebrow(cellTitle: string, teamNumber: number, nickname: string): string {
  return `${cellTitle} · ${String(teamNumber)} ${nickname}`;
}

/** A District tab per event cell's title: one team can have two open event rows. */
export function districtLedgerVerdictEventCellTitle(title: string, eventName: string): string {
  return `${title} at ${districtLedgerShortEventName(eventName)}`;
}

/** The label beside the chart's dashed cutoff line. */
export function districtLedgerVerdictCutoffLabel(figure: string): string {
  return `cutoff, ${figure}`;
}

/** The label at the top right of a Qualification chart. */
export function districtLedgerVerdictCapLabel(ceiling: number): string {
  return `${String(ceiling)} cap`;
}

/** The District grand total's earned chip text: every settled event, in row order. */
export function districtLedgerVerdictEarnedAt(eventNames: readonly string[]): string {
  return `earned at ${eventNames.map(districtLedgerShortEventName).join(", ")}`;
}

/** The District grand total's predicted chip text for one open event. */
export function districtLedgerVerdictPredictedAt(eventName: string): string {
  return `predicted at ${districtLedgerShortEventName(eventName)}`;
}

/** The suffix the Champ DCMP chip carries while the field is still open, clamped by the same two limits. */
export function champLedgerVerdictFieldSuffix(chance: number): string {
  if (chance * 100 < DISTRICT_LEDGER_CHANCE_FLOOR_PERCENT) return `, in the field <${String(DISTRICT_LEDGER_CHANCE_FLOOR_PERCENT)}% of runs`;
  const percent = Math.min(Math.round(chance * 100), DISTRICT_LEDGER_CHANCE_CEILING_PERCENT);
  return `, in the field ${String(percent)}% of runs`;
}

/** One outcome row's points, with the unit: "30 pts", "27 to 48 pts". */
export function districtLedgerOutcomePointsLabel(points: number, pointsHigh?: number): string {
  return `${districtLedgerOutcomePointsRange(points, pointsHigh ?? points)} pts`;
}
