/**
 * EVERY STRING the District Locks tab prints, in one module.
 * Content-as-data: exported string constants, no JSX, no React import.
 *
 * NOT TO BE CONFUSED with 10-08's methodology module, which lives at
 * `apps/web/src/components/methodology/districtLedgerContent.ts` — a different
 * file in a different directory. The two have similar names and hold different
 * things: this one is tab chrome, that one is methodology prose, and only the
 * methodology one is bound by the methodology voice gate.
 *
 * The definitions and the legend keys below are lifted CHARACTER FOR CHARACTER
 * from `10-UI-SPEC.md`'s `## Copy` section. They are a contract and a test pins
 * them.
 */
import type { DistrictCellPay, DistrictPlayoffBestGuess, DistrictPlayoffFinishId } from "./districtLedgerOutcomes.js";

/** The tab's own label and its URL id — the id is `searchParams.ts`'s `DISTRICT_TABS` member, restated here only as the panel's test id root. */
export const DISTRICT_LEDGER_TAB_LABEL = "District Locks";

/**
 * The table's column labels, in render order. The header renders FROM this
 * tuple, so the labels and the column count cannot disagree.
 */
export const DISTRICT_LEDGER_COLUMN_LABELS = [
  "Team",
  "Status",
  "Grand total",
  "Event",
  "Event total",
  "Qualification",
  "Alliance selection",
  "Playoffs",
  "Awards",
] as const;

/**
 * TBA's own district event naming template: a district code, the word
 * "District", an optional dash, the event's own name, then the word "Event"
 * and an optional "#N" for a district that runs two events under one name.
 *
 * The Event cell prints the SHORT form so the ledger's nine columns fit at
 * 1280px, and it only ever shortens a name that matches this template WHOLE:
 * a name that does not carry the prefix and the "Event" suffix is printed
 * verbatim, never guessed at. "PNW District Oregon State Fair Event" becomes
 * "Oregon State Fair"; "FIM District - Kettering University Event #1" becomes
 * "Kettering University #1"; "ISR District Event #1" and any non-district
 * name are left exactly as TBA published them.
 *
 * A SPONSOR TAIL IS DROPPED (Jacob, 2026-10-04): most Michigan events publish
 * as "FIM District Chelsea Event presented by DTE", which the template used to
 * refuse whole, so the picker's menu and the Event cell printed the full name.
 * "presented by <anyone>" after the word "Event" is now part of the template
 * and is not printed; the event's own name is still never guessed at.
 */
const DISTRICT_EVENT_NAME_TEMPLATE = /^[A-Za-z]{2,6} District (?:- )?(.+?) Event( #\d+)?(?: presented by .+)?$/;

export function districtLedgerShortEventName(eventName: string): string {
  const match = DISTRICT_EVENT_NAME_TEMPLATE.exec(eventName);
  if (match === null) return eventName;
  return `${match[1]!}${match[2] ?? ""}`;
}

/**
 * The name the Locks milestone picker prints for an event. A district
 * championship prints "DCMP" (Jacob, 2026-10-04: the full name made the event
 * menu too wide), and one of its divisions prints "DCMP <division>" so two
 * divisions never share a label. Every other event prints the ledger's own
 * short form.
 */
export function locksPickerEventName(eventName: string, isDcmp: boolean): string {
  if (!isDcmp) return districtLedgerShortEventName(eventName);
  const division = / - ([^-]+?) Division$/.exec(eventName);
  return division === null ? "DCMP" : `DCMP ${division[1]!.trim()}`;
}

/** The per-event stage word the Event cell prints beside the name and week. */
export const DISTRICT_LEDGER_STAGE_WORDS = {
  unstarted: "not started",
  quals: "quals",
  selection: "alliance selection",
  playoffs: "playoffs",
  awards: "awards",
  done: "final",
} as const;

/** What a cell prints when the tab holds no distribution for it — an honest absence, never a fabricated zero. */
export const DISTRICT_LEDGER_UNAVAILABLE_CELL = "not available";

/**
 * What a cell prints while its event's artifacts, or the run that prices it,
 * are still arriving (quick task 261007-4qr). The same word as
 * `CHAMP_LEDGER_CUTOFF_PENDING_FIGURE`, so the cells and the predicted cutoff
 * say one thing at one moment. Written as a literal because that constant is
 * declared later in this file; `LedgerParts.test.tsx` pins the two equal.
 */
export const DISTRICT_LEDGER_PENDING_CELL = "pending";

/** The prefix a median-form cell's second line carries. "likely" means 8 of 10 runs land there — the 10th to 90th percentile in plain words. */
export const DISTRICT_LEDGER_LIKELY_PREFIX = "likely";

/**
 * The lumpy-category words: the outcome the bold line's chance measures.
 *
 * ONE GRAMMAR FOR EVERY OPEN CELL (quick task 261008-3il): the chance first,
 * then the outcome in one or two words, and on the small line the points that
 * outcome pays, read from the pay tables. The chance form is now the Awards
 * cell and an Alliance selection cell with no routes, for example `56% award`
 * over `pays 5 or 10`. The Playoffs cell names a best guess finish instead (see
 * `DISTRICT_LEDGER_PLAYOFF_FINISH_WORDS`).
 */
export const DISTRICT_LEDGER_CHANCE_WORDS = {
  alliance: { bold: "picked" },
  award: { bold: "award" },
} as const;

/**
 * The Playoffs cell of a team on NO ALLIANCE once alliance selection is final
 * (quick task 261008-3il). No percentage, because the open question is only
 * whether an alliance calls it up as a backup robot, which 2 to 5 percent of
 * unpicked teams were across 2016 to 2026. The cell stays blue, because that
 * call can still pay it playoff points.
 */
export const DISTRICT_LEDGER_NOT_PICKED_WORDS = { bold: "not picked", small: "backup call only" } as const;

/** The two legend keys, verbatim from the UI-SPEC. */
export const DISTRICT_LEDGER_LEGEND_EARNED = "earned, final";
export const DISTRICT_LEDGER_LEGEND_OPEN = "still open · click to see";

/**
 * The likely, tilde and percent explainer (quick task 261008-3il, reworded in
 * 261014-jfx): the tilde marks this site's predictions, a predicted point figure
 * and a Playoffs best guess finish alike, and a percentage, which never carries a
 * tilde, is a share of the 1,000 runs.
 */
export const DISTRICT_LEDGER_LEGEND_EXPLAINER = "likely = 8 of 10 runs land here · ~ = this site's prediction · % = share of 1,000 runs";

// ---------------------------------------------------------------------------
// The Locks milestone picker (sketch 024 variant Q)
// ---------------------------------------------------------------------------

/** The label beside the event menu, and the two pills. Sketch 024 Q's own words. */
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

/**
 * The stepper's group row: each label and its grid column span over the
 * thirteen stops (quick task 261007-3g2). The Playoffs group spans FIRST's five
 * rounds and the Finals, six columns; sketch 024 Q's Playoffs half stop is
 * superseded by them.
 */
export const DISTRICT_LEDGER_MILESTONE_GROUPS: readonly { readonly label: string; readonly from: number; readonly to: number }[] = [
  { label: "Schedule", from: 1, to: 2 },
  { label: "Qualification", from: 2, to: 6 },
  { label: "Alliances", from: 6, to: 7 },
  { label: "Playoffs", from: 7, to: 13 },
  { label: "Awards", from: 13, to: 14 },
];

/** The short word under each stop, keyed by milestone, in stop order. `playoffs` is the Finals stop. */
export const DISTRICT_LEDGER_MILESTONE_SUB_WORDS = {
  schedule: "Out",
  q1: "¼",
  q2: "½",
  q3: "¾",
  qualsDone: "Done",
  alliance: "Done",
  round1: "R1",
  round2: "R2",
  round3: "R3",
  round4: "R4",
  round5: "R5",
  playoffs: "Finals",
  awards: "Done",
} as const;

/**
 * The shorter sub word printed at phone width, where thirteen columns leave a
 * stop too narrow for the full one. Only the label changes: the stop's
 * accessible name and title keep the long words ("finals done").
 *
 * Measured at 375px (quick task 261007-3g2): a column is about 24px wide and
 * "Done" at 11px is 26px, so the Quals done and Alliances done labels, side by
 * side, overlapped. They print Q and A there, in the same letter shorthand as
 * R1 to R5 and F; the Awards "Done" sits beside F and fits.
 */
export const DISTRICT_LEDGER_MILESTONE_NARROW_SUB_WORDS: Partial<Record<keyof typeof DISTRICT_LEDGER_MILESTONE_SUB_WORDS, string>> = {
  qualsDone: "Q",
  alliance: "A",
  playoffs: "F",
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

/**
 * The event menu's group label. TBA weeks are zero indexed and every page on
 * this site prints them one based; the DCMP tier gets its own group.
 */
export function locksPickerGroupLabel(group: { readonly week: number | null; readonly isDcmp: boolean }, status: keyof typeof LOCKS_PICKER_GROUP_STATUS_WORDS): string {
  const head = group.isDcmp ? "DCMP" : group.week === null ? "Week not published" : `Week ${String(group.week + 1)}`;
  return `${head} · ${LOCKS_PICKER_GROUP_STATUS_WORDS[status]}`;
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

/** The team-number search box's label and placeholder. */
export const DISTRICT_LEDGER_SEARCH_LABEL = "Team number";
export const DISTRICT_LEDGER_SEARCH_PLACEHOLDER = "Search a team number";

/** The Locks run progress bar's accessible name (quick task 261007-481). */
export const DISTRICT_LEDGER_RUN_PROGRESS_LABEL = "Simulation progress";

/** The bar's spoken value; singular "event" when the run holds one, since a Live tab usually runs exactly one and "0 of 1 events" misreads (quick task 261007-481). */
export function districtLedgerRunProgressText(completed: number, total: number): string {
  return `${String(completed)} of ${String(total)} ${total === 1 ? "event" : "events"} simulated`;
}

/**
 * THE CUTOFF'S FOUR LABELS, shared by the stat line and every grand total
 * dashed rule so the two can never print different words (quick task
 * 260926-37q).
 *
 * `predicted` is the ordinary reading. `predictedDistrictOnly` is the champ
 * tab's pre registration window, where the grand totals behind the cutoff are
 * the district season alone and the label has to say so. `settled` drops the
 * word predicted where every team in the pool is done. `capacityUnknown` is
 * the shipped unpublished capacity wording, unchanged.
 */
export const DISTRICT_LEDGER_CUTOFF_LABELS = {
  predicted: "Predicted cutoff",
  predictedDistrictOnly: "Predicted cutoff (district only)",
  settled: "Cutoff",
  capacityUnknown: "Capacity not published",
} as const;

/**
 * The cutoff's own figure: a tilde on a prediction, a bare integer on a settled
 * one.
 *
 * THE TILDE IS THIS TAB'S STANDING RULE (quick task 260925-m7e): every
 * predicted figure on either Locks tab carries one, and a settled figure never
 * does.
 */
export function districtLedgerCutoffFigure(points: number, isFinal: boolean): string {
  const figure = String(Math.round(points));
  return isFinal ? figure : `~${figure}`;
}

/**
 * The cutoff's likely range: the 10th to the 90th percentile of where the line
 * landed across the runs, as WHOLE NUMBERS with an en dash.
 *
 * `undefined` where the two rounded ends coincide, on `openCellLines`' own
 * recorded rule: a percentile range whose ends are the same number says
 * nothing worth printing, and printing it invites a reader to read a spread
 * into it that is not there.
 *
 * The en dash is the range separator and the plus minus codepoint never
 * appears — it is reserved for exactly one standard deviation of full
 * predictive variance, which this is not.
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
 * line as a total that is safe to reach: only the Locked status is proven.
 */
export const DISTRICT_LEDGER_CUTOFF_WARNING = "This line can move. Only Locked is a guarantee.";

/** The empty state when the team search matches nothing. */
export const DISTRICT_LEDGER_NO_MATCHES = "No team matches that number.";

/**
 * Jacob's five status words, in the fixed order the chip row renders. The data
 * status `eliminated` is NEVER printed, and neither is the champ tab's sixth
 * verdict word for `contending` — this tab's "Out of range" means the median
 * projection, not elimination, which is exactly why the district tier needed
 * its own vocabulary.
 */
export const DISTRICT_LEDGER_STATUS_LABELS = {
  prequalified: "Prequalified",
  locked: "Locked",
  inRange: "In range",
  outOfRange: "Out of range",
  lockedOut: "Locked out",
} as const;

/** The variant a team locked BY AN AWARD renders — a note on one status, never a second status. */
export const DISTRICT_LEDGER_LOCKED_AWARD_LABEL = "Locked · award";

/**
 * THE SIXTH STATUS WORD (quick task 261005-04t, D-06), kept OUT of
 * `DISTRICT_LEDGER_STATUS_LABELS` on purpose: tests iterate that record's
 * values, and Declined is shown only on the Live view once the District
 * Championship has started, only where some team earned a place and is not in
 * its field.
 */
export const DISTRICT_LEDGER_DECLINED_LABEL = "Declined";

/**
 * The two printing limits sketch 020's language rules set on a chance, in
 * Jacob's own words: "Never show '>99%', print '99%'", and "A chance under 5%
 * is never printed as a number".
 *
 * BOTH ARE ABOUT WHAT THE NUMBER WOULD DO TO A READER, not about precision. A
 * team's season is never actually over while a slot can still come back to it
 * through a decline, a waitlist or a wildcard, so a printed 100 would be a
 * promise the page cannot keep; and a printed 2 reads as a verdict the run set
 * has no business handing down.
 */
export const DISTRICT_LEDGER_CHANCE_CEILING_PERCENT = 99;
export const DISTRICT_LEDGER_CHANCE_FLOOR_PERCENT = 5;

/** What a chance below the floor prints instead of a number. */
export const DISTRICT_LEDGER_CHANCE_BELOW_FLOOR = "<5% chance";

/**
 * The one line printed under an In range or Out of range chip.
 *
 * Takes a chance in `[0, 1]` and returns the whole line, so no caller ever
 * multiplies by a hundred or rounds on its own. The word `eliminated` never
 * appears here or anywhere else on this tab.
 */
export function districtLedgerChanceLine(chance: number): string {
  // The FLOOR is tested against the chance itself, before rounding: the rule
  // is that a chance under 5% never prints as a number, and 4.9% rounded to 5
  // would be exactly that number.
  if (chance * 100 < DISTRICT_LEDGER_CHANCE_FLOOR_PERCENT) return DISTRICT_LEDGER_CHANCE_BELOW_FLOOR;
  // The CEILING is a clamp on the printed value rather than on the chance,
  // because the thing being forbidden is the printed 100.
  const percent = Math.min(Math.round(chance * 100), DISTRICT_LEDGER_CHANCE_CEILING_PERCENT);
  return `${String(percent)}% chance`;
}

/** What a team renders when TBA published no capacity for this district-year — plain text, no chip, exactly as the shipped champ tab does for `unknown`. */
export const DISTRICT_LEDGER_CAPACITY_NOT_PUBLISHED = "Capacity not published";

/**
 * The five definitions, VERBATIM from `10-UI-SPEC.md`'s `## Copy` section. A
 * test pins them character for character.
 *
 * WHERE THE DISTRICT TAB PRINTS THEM since quick task 261004-uw4: wherever In
 * range and Out of range are still cut at the median projections, which is a
 * position where every team still racing for points is settled, and the
 * excluded team fallback (a run that landed but left a team out). Both
 * sentences are exactly that rule. Everywhere else the tab prints
 * `DISTRICT_LEDGER_SIMULATED_STATUS_DEFINITIONS` below.
 */
export const DISTRICT_LEDGER_STATUS_DEFINITIONS = {
  prequalified: "prequalified by FIRST",
  locked: "mathematically qualified, no matter what, on district points or an award",
  inRange: "if every team earned its median predicted points, this team would qualify",
  outOfRange: "if every team earned its median predicted points, this team would not qualify",
  lockedOut: "cannot earn enough district points to qualify",
} as const;

/**
 * THE DISTRICT TAB'S DEFINITIONS WHILE THE SIMULATED LINE IS IN PLAY (quick
 * task 261004-uw4): printed while the predicted cutoff is the median of the
 * simulated line, and while that line is pending or cannot be drawn. In range
 * and Out of range cut at the predicted cutoff there, so the two "if every
 * team earned its median" sentences above would be false for every team
 * between the old line and the new one.
 *
 * TWO SETS RATHER THAN ONE SENTENCE FOR BOTH, deliberately. Under the midpoint
 * rule an Out of range team can sit exactly AT the printed cutoff (a first
 * team out at 59 and a last team in at 59.4 print a cutoff of 59), so "sit
 * below the predicted cutoff" is not true of that rule, and "would not
 * qualify at the medians" is not true of this one. The other three read as
 * the set above.
 */
export const DISTRICT_LEDGER_SIMULATED_STATUS_DEFINITIONS: Readonly<Record<keyof typeof DISTRICT_LEDGER_STATUS_DEFINITIONS, string>> = {
  ...DISTRICT_LEDGER_STATUS_DEFINITIONS,
  inRange: "this team's median predicted points sit at or above the predicted cutoff",
  outOfRange: "this team's median predicted points sit below the predicted cutoff",
};

/**
 * THE DISTRICT TAB'S DEFINITIONS WHILE IT SHOWS THE CHAMPIONSHIP FIELD (quick
 * task 261005-04t, D-06): printed on the Live view once the District
 * Championship has started and capacity is published, where who is in its
 * field decides what the tab shows. Locked, Declined and Locked out describe
 * the field there, not the points guarantee, so the base set's two sentences
 * would be false for a late entry and for a team that gave its place up.
 *
 * Declined MAKES NO CLAIM ABOUT WHY a team is absent: earned a place and is
 * not in the field is all the artifact can show. Its line prints only where
 * some team reads Declined. The other three read as the base set's.
 */
export const DISTRICT_LEDGER_FIELD_STATUS_DEFINITIONS: Readonly<Record<keyof typeof DISTRICT_LEDGER_STATUS_DEFINITIONS, string>> & { readonly declined: string } = {
  ...DISTRICT_LEDGER_STATUS_DEFINITIONS,
  locked: "in the District Championship field",
  declined: "earned a place at the District Championship and is not in its field",
  lockedOut: "did not earn a place at the District Championship",
};

/**
 * THE CHAMP TAB'S DEFINITIONS (quick task 260927-syh). Its In range and Out of
 * range no longer cut at "every team earns its median": since 260927-6bf they
 * cut at the predicted cutoff, which is the simulated line while DCMP awards
 * are still to come, so the Championship slots award winners take are already
 * in it. The between property makes both sentences true of the boundary
 * cutoff after the awards post as well. The other three read as the district
 * tab's do.
 */
export const CHAMP_LEDGER_STATUS_DEFINITIONS: Readonly<Record<keyof typeof DISTRICT_LEDGER_STATUS_DEFINITIONS, string>> = {
  ...DISTRICT_LEDGER_STATUS_DEFINITIONS,
  inRange: "this team's median predicted points sit at or above the predicted cutoff, which already counts the slots DCMP award winners take",
  outOfRange: "this team's median predicted points sit below the predicted cutoff",
};

/** The drawer's two plot labels, used as their accessible names. */
export const DISTRICT_LEDGER_DRAWER_CELL_PLOT_LABEL = "Points for this category";
export const DISTRICT_LEDGER_DRAWER_GRAND_PLOT_LABEL = "Grand total district points";

/**
 * The named outcomes the Playoffs and Awards drawers list instead of drawing a
 * histogram.
 *
 * NAMES RATHER THAN POINT VALUES. Both categories pay exactly one of four or
 * five values, and every one of them has a name the reader already uses. A
 * histogram over the same distribution draws four bars and twenty-six gaps and
 * asks the reader to read a placement off an x position.
 */
export const DISTRICT_LEDGER_PLAYOFF_OUTCOME_LABELS = {
  winner: "Wins the event",
  finalist: "Finalist",
  third: "Third place",
  fourth: "Fourth place",
  none: "Out before the top four",
  notPicked: "Not picked",
} as const;

/**
 * The Playoffs drawer's labels for the five finishes a best guess can name.
 * The drawer headline and its most likely tile print these, so they name the
 * cell's own best guess (quick task 261014-i1c). The three single finishes reuse
 * the outcome list's labels; third and fourth, grouped, read as one.
 */
export const DISTRICT_LEDGER_PLAYOFF_FINISH_LABELS: Readonly<Record<DistrictPlayoffFinishId, string>> = {
  first: DISTRICT_LEDGER_PLAYOFF_OUTCOME_LABELS.winner,
  second: DISTRICT_LEDGER_PLAYOFF_OUTCOME_LABELS.finalist,
  thirdOrFourth: "Third or fourth place",
  fifthToEighth: DISTRICT_LEDGER_PLAYOFF_OUTCOME_LABELS.none,
  notPicked: DISTRICT_LEDGER_PLAYOFF_OUTCOME_LABELS.notPicked,
};

/** See `DISTRICT_LEDGER_PLAYOFF_OUTCOME_LABELS`. `judged` is any other team award that pays points (5 points before the tier weight), the award support's own second bin. Its label matches the methodology pages' "other team awards" (quick task 261015-3g4); the id is unchanged. */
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
 * One outcome row's chance, as one string. No percentage on either Locks tab
 * carries a tilde (quick task 261008-3il).
 *
 * THREE CASES, and the difference between them is what the reader is being told:
 *
 *   exactly zero  -> `0%`. No run produced this outcome, which is a count
 *                    rather than an estimate.
 *   under a half   -> `<1%`, because `0%` beside a non-zero chance reads as
 *                    impossible when it is merely unlikely.
 *   anything else  -> the whole percent, capped at
 *                    `DISTRICT_LEDGER_CHANCE_CEILING_PERCENT`, because a team is
 *                    never given a 100 percent verdict.
 *
 * Deliberately NOT `districtLedgerChanceLine`'s 5-to-99 band: that band is about
 * a chance printed as a VERDICT beside a team's status, where a 2% reads as a
 * sentence being passed. These are the pieces one cell's own distribution breaks
 * into, and they have to sum to a hundred for the list to make sense.
 */
export function districtLedgerOutcomeChance(chance: number): string {
  if (chance <= 0) return "0%";
  if (chance < 0.005) return "<1%";
  return districtLedgerCellChance(chance);
}

/** The Team cell's rookie bonus line, printed only when the bonus is non zero: 10 points in a team's first season, 5 in its second, added once per season. */
export function districtLedgerRookieBonusLine(points: number): string {
  return `+${String(points)} rookie bonus`;
}

/**
 * THIS TAB'S OWN WORDING of the conservatism caveat.
 *
 * Declared here rather than inside a component: this module is where every
 * string on either Locks tab lives, and `ChampLocksLedger.tsx` prints this
 * very constant beside its own provenance sentence.
 */
export const DISTRICT_LEDGER_CAVEAT =
  "A Locked verdict is a guarantee. A team that is not Locked has not been eliminated: declines, waitlist movement and wildcard slots can only ever help a team's chances, never hurt them.";

/**
 * The sentence the champ tab does not need, because this tab PREDICTS and that
 * one does not. Flat third person, no dash characters.
 */
export const DISTRICT_LEDGER_PROVENANCE =
  "Grey numbers are TBA's own. Every blue number is a prediction from this site's own simulation.";

/**
 * THE ALLIANCE SELECTION CELL'S ROUTE WORDS (quick task 260925-w4y).
 *
 * The bold line names the LIKELIER ROUTE after its chance, in the one grammar
 * every open cell shares (quick task 261008-3il): `60% captain` over
 * `pays 9 to 16`, or `60% picked` over `pays 1 to 8`. The small line is what
 * that route pays, from the route rows the drawer lists.
 *
 * `DISTRICT_LEDGER_CHANCE_WORDS.alliance` still ships: it is what a cell with
 * NO route counts prints, which is every baked event, and its chance is the
 * chance of any selection points rather than of one route.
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
 * The small line an Alliance selection cell prints once the ALLIANCES ARE
 * ANNOUNCED and every run put the team on one alliance in one slot: the route,
 * then the alliance it is on.
 *
 * No tilde, on the same terms as the Playoffs cell's settled placement line:
 * with the alliances announced the route is TBA's own, not a prediction. A
 * fixed ranking alone never prints it (quick task 261014-ol6): the picks are
 * drawn, so at Quals done the route is a chance. The bold line beside it still
 * carries a tilde, because the POINTS are this site's reading until TBA posts
 * them.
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
 * One outcome row's point value as a RANGE, or as a single number where the two
 * ends meet.
 *
 * "9 to 16" rather than a dash, because a dash between two numbers on this tab
 * means a percentile range (the `likely` line) and these are not percentiles.
 * Never the plus-minus codepoint, which is reserved for one standard deviation of
 * full predictive variance.
 */
export function districtLedgerOutcomePointsRange(minPoints: number, maxPoints: number): string {
  const low = Math.round(minPoints);
  const high = Math.round(maxPoints);
  return low === high ? String(low) : `${String(low)} to ${String(high)}`;
}

/**
 * A median form cell's small line: the likely prefix, then the 10th to the
 * 90th percentile as whole numbers joined by "to" (quick task 261008-3il).
 * Each end is rounded exactly as `districtLedgerVerdictLikelyRange` rounds it,
 * so the cell and the drawer's likely tile print one pair of numbers; where
 * the two ends meet it prints one.
 */
export function districtLedgerCellLikelyText(p10: number, p90: number): string {
  return `${DISTRICT_LEDGER_LIKELY_PREFIX} ${districtLedgerOutcomePointsRange(Math.round(Math.max(0, p10)), Math.round(Math.max(0, p90)))}`;
}

/** The word an open cell's small line starts with: what its headline outcome pays. */
export const DISTRICT_LEDGER_PAYS_PREFIX = "pays";

/**
 * AN OPEN CELL'S SMALL LINE: the points its headline outcome pays, read from the
 * pay tables (quick task 261008-3il). No tilde, because a pay table value is not
 * a prediction.
 *
 * One value prints alone, two print with "or", and three or more, like every
 * range, print low "to" high through `districtLedgerOutcomePointsRange`, the
 * drawer's own range rule, so the line never carries a dash.
 */
export function districtLedgerPaysLine(pay: DistrictCellPay): string {
  if (pay.kind === "range") return `${DISTRICT_LEDGER_PAYS_PREFIX} ${districtLedgerOutcomePointsRange(pay.low, pay.high)}`;
  const { values } = pay;
  const low = values[0] ?? 0;
  const high = values[values.length - 1] ?? low;
  if (values.length === 2) return `${DISTRICT_LEDGER_PAYS_PREFIX} ${String(Math.round(low))} or ${String(Math.round(high))}`;
  return `${DISTRICT_LEDGER_PAYS_PREFIX} ${districtLedgerOutcomePointsRange(low, high)}`;
}

/**
 * The mark a Playoffs cell's bold line starts with: the finish it names is its
 * best guess. A tilde, the site's own mark for a prediction, written with no
 * space, so the cell reads `~3rd or 4th` (Jacob, 2026-10-14: "best guess" was
 * too wordy on the site).
 */
export const DISTRICT_LEDGER_PLAYOFF_BEST_GUESS_PREFIX = "~";

/** The finish each best guess names, in the cell's lower case words. */
export const DISTRICT_LEDGER_PLAYOFF_FINISH_WORDS: Readonly<Record<DistrictPlayoffFinishId, string>> = {
  first: "1st",
  second: "2nd",
  thirdOrFourth: "3rd or 4th",
  fifthToEighth: "5th to 8th",
  notPicked: DISTRICT_LEDGER_NOT_PICKED_WORDS.bold,
};

/**
 * The small line word of a not picked best guess (Jacob, 2026-10-14): the chance
 * is the share of runs on ANY alliance, captains included, so it reads
 * `3% on an alliance`. Unlike the Alliance selection cell's `picked`, which
 * excludes captains.
 */
export const DISTRICT_LEDGER_PLAYOFF_ON_ALLIANCE_WORDS = "on an alliance";

/** What that chance prints where it rounds to zero: a real draft can still surprise, so the line never says a flat 0%. */
export const DISTRICT_LEDGER_PLAYOFF_ON_ALLIANCE_FLOOR = "<1%";

/**
 * A chance as the whole number of runs out of 100 that the drawer headline
 * prints. One expression, so the cell's small line and the headline can never
 * add to anything but 100.
 */
export function districtLedgerOutcomeRunCount(chance: number): number {
  return Math.round(100 * chance);
}

/**
 * THE PLAYOFFS CELL'S TWO LINES (quick task 261014-i1c): the best guess finish
 * and its chance in bold, then what it pays on the small line, for example
 * `~3rd or 4th 36%` over `pays 7 or 13`. The chance goes through
 * `districtLedgerCellChance`, so it never reads 100% and never carries a
 * tilde. Until 2026-10-15 the chance sat on the small line (`36% · pays 7 or
 * 13`); Jacob moved it up because that line made the Playoffs column too wide.
 *
 * A NOT PICKED BEST GUESS (quick task 261014-jfx) prints `~not picked` over
 * `3% on an alliance`, with no pays line. The small chance is the share of runs
 * on any alliance, printed as 100 minus the headline's not picked run count
 * (through `districtLedgerCellChance`), so `97 of 100` never sits beside a
 * mismatched percent and the figure never reads 100%.
 *
 * IT NEVER READS 0% EITHER: a figure that rounds to zero prints `<1%`. Once
 * qualification is over the simulated draft is the same in every run, so a team
 * it leaves out would read 0%, yet real captains do not pick by rating alone
 * (2026 UNC Asheville: 6932 read 0% at Quals done and was picked). Jacob,
 * 2026-10-14: floor it, the same idea as never printing 100%.
 */
export function districtLedgerPlayoffBestGuessLines(guess: DistrictPlayoffBestGuess): { bold: string; small: string } {
  if (guess.id === "notPicked") {
    const onAlliance = 100 - districtLedgerOutcomeRunCount(guess.chance);
    const figure = onAlliance < 1 ? DISTRICT_LEDGER_PLAYOFF_ON_ALLIANCE_FLOOR : districtLedgerCellChance(onAlliance / 100);
    return {
      bold: `${DISTRICT_LEDGER_PLAYOFF_BEST_GUESS_PREFIX}${DISTRICT_LEDGER_PLAYOFF_FINISH_WORDS.notPicked}`,
      small: `${figure} ${DISTRICT_LEDGER_PLAYOFF_ON_ALLIANCE_WORDS}`,
    };
  }
  return {
    bold: `${DISTRICT_LEDGER_PLAYOFF_BEST_GUESS_PREFIX}${DISTRICT_LEDGER_PLAYOFF_FINISH_WORDS[guess.id]} ${districtLedgerCellChance(guess.chance)}`,
    small: districtLedgerPaysLine(guess.pay),
  };
}

/** The two words an open Playoffs cell's small line starts with where the team has secured playoff points. */
export const DISTRICT_LEDGER_SECURED_PREFIX = "at least";

/**
 * THE SECURED LINE of an open Playoffs cell (quick task 261012-mw2, D4): the
 * two words, the points rounded to a whole number and, where the cell has a
 * small line of its own, a middle dot between two spaces and then that line,
 * UNCHANGED. `at least 60 · pays 60`; with no line of its own,
 * `at least 60`.
 *
 * WHAT THE FIGURE IS: the playoff points the wins of the team's alliance have
 * already secured for it, the least The Blue Alliance's pay rule can still
 * pay it however the rest of the bracket goes
 * (`packages/core/districts/securedPlayoffPoints.ts`). It is a proven least
 * and not a prediction, so it carries no tilde, and it is a count of points,
 * so it carries no percent sign. Lower case, and no hyphen or dash of any
 * kind, on the pays line's own precedent.
 *
 * WHAT COMES AFTER IT is the cell's own text (what the best guess finish
 * pays, or a median fallback's likely range). This function does
 * not read it, and the points in it are not netted of the figure: `pays 60` is
 * still what the placement pays in all.
 *
 * The caller decides WHERE the line prints (`openCellLines` in
 * `LedgerParts.tsx`: a Playoffs cell that is not a not picked cell, and only
 * for a figure above zero). This function only spells it.
 */
export function districtLedgerSecuredLine(secured: number, rest?: string): string {
  const line = `${DISTRICT_LEDGER_SECURED_PREFIX} ${String(Math.round(secured))}`;
  return rest === undefined ? line : `${line} · ${rest}`;
}

/**
 * A GREY FINAL CELL'S FIGURE (quick task 261010-66y, CONTEXT D6): the rounded
 * integer, behind the words `up to` where the value is a settled Playoffs
 * value that is not TBA's own number yet (`DistrictLedgerCell.upTo`). Lower
 * case, no dash character and no tilde: the tilde marks this site's predictions,
 * and this is the most a decided placement pays, not a prediction. The table
 * cell and the total's drawer chip both print through this one function.
 */
export function districtLedgerFinalFigure(earned: number, upTo: boolean): string {
  const figure = String(Math.round(earned));
  return upTo ? `up to ${figure}` : figure;
}

/**
 * AN OPEN CELL'S CHANCE: the rounded whole percent, capped at
 * `DISTRICT_LEDGER_CHANCE_CEILING_PERCENT`, with no tilde (quick task
 * 261008-3il). A team is never given a 100 percent verdict. There is no floor:
 * a chance that rounds to zero prints `0%`.
 */
export function districtLedgerCellChance(chance: number): string {
  const percent = Math.min(Math.round(chance * 100), DISTRICT_LEDGER_CHANCE_CEILING_PERCENT);
  return `${String(Math.max(0, percent))}%`;
}

// ---------------------------------------------------------------------------
// THE CHAMP LOCKS TAB (sketch 022, quick task 260925-xab)
//
// Every string the champ tab prints lives here too, beside the district tier's,
// rather than in a second copy module: the two tabs share every chip, every
// definition, every legend key and the whole drawer vocabulary, and splitting
// the file would be splitting one contract in half. The names all carry the
// `CHAMP_LEDGER_` prefix, so a reader can see at a glance which tier a string
// belongs to.
// ---------------------------------------------------------------------------

/** The champ tab's own label. Its URL id stays `champ-locks`, which is `searchParams.ts`'s `DISTRICT_TABS` member. */
export const CHAMP_LEDGER_TAB_LABEL = "Champ Locks";

/**
 * The count each Locks tab carries beside its label (quick task 261015, the
 * segmented tab strip): how many of the tier's published slots are already
 * taken by a team the verdicts read as Locked, on the LIVE artifact. "called"
 * because a Locked team's slot is called for it, whatever the rest of the
 * season does. With no published capacity only the locked count prints.
 */
export function locksTabSlotsText(locked: number, slots: number | null): string {
  if (slots === null) return `${String(locked)} locked`;
  return `${String(locked)} of ${String(slots)} slots called`;
}

/**
 * The champ table's column labels, in render order.
 *
 * "Source" rather than "Event" (the sketch 022 question, answered): the two
 * rows are a SUMMED set of district events and one championship, so neither
 * one is an event, and "Points" would repeat every header beside it.
 * "Subtotal" rather than "Event total" for the same reason.
 */
export const CHAMP_LEDGER_COLUMN_LABELS = [
  "Team",
  "Status",
  "Grand total",
  "Source",
  "Subtotal",
  "Qualification",
  "Alliance selection",
  "Playoffs",
  "Awards",
] as const;

/** The two row labels, in the fixed order the table renders them. */
export const CHAMP_LEDGER_ROW_LABELS = { district: "District points", dcmp: "DCMP points" } as const;

/**
 * The award variant the district tier never has: the District Championship's
 * WINNING ALLIANCE also qualifies for the FIRST Championship, which is a
 * different and more specific claim than a judged award.
 * `DISTRICT_LEDGER_LOCKED_AWARD_LABEL` covers the judged case unchanged.
 */
export const CHAMP_LEDGER_LOCKED_WINNER_LABEL = "Locked · winner";

/** The DCMP row's small line for a team the field has left out. */
export const CHAMP_LEDGER_NOT_IN_FIELD_LINE = "not in the field";

/**
 * The DCMP row's small line for a team outside the SIMULATED field at a
 * rewound stop or at Now before the championship starts (quick tasks
 * 261007-mxf and 261014-j4i): the championship is simulated over the Locked
 * plus In range teams there, and this team is not one of them.
 */
export const CHAMP_LEDGER_OUT_OF_RANGE_LINE = "outside the simulated field";

/**
 * What a DCMP cell prints for a team outside the field: an EM DASH, built from
 * its codepoint so this file never types the glyph.
 *
 * The dash means "not in the field" and nothing else on this tab, which is why
 * the pre-registration window below prints words instead of reusing it.
 */
export const CHAMP_LEDGER_NOT_IN_FIELD_CELL = String.fromCharCode(0x2014);

/**
 * THE PRE-REGISTRATION WINDOW, in two strings.
 *
 * `remainingEvents` on the district artifact is built from TBA registrations,
 * and a team registers for its District Championship only AFTER it qualifies.
 * So for most of the district season nothing on the artifact names the DCMP at
 * all: no dcmp-tier `eventPoints` row, no dcmp-tier `remainingEvents` row, no
 * event key to fetch and no baked sidecar to read. The DCMP row then has
 * nothing to predict, and it says so in words.
 *
 * NOT THE EM DASH, which already means "not in the field" here, and not "not
 * available", which is what a cell says when a prediction was attempted and
 * refused. This is a third thing: the championship has not been priced yet
 * because the field it would be priced over does not exist yet.
 *
 * Since quick task 261007-mxf a rewound stop before the championship simulates
 * it over the Locked plus In range field, so a team there reads four real
 * cells, or "out of range" when it is outside that simulated field. Since quick
 * task 261014-j4i the live view does the same at Now. The reading survives only
 * where the estimate still stands at Now (a district whose championship is on no
 * row of the artifact, a season the as-of pricer cannot price, and a registered
 * team outside the simulated field whose own championship row is not
 * published), plus the instant before a stop's position resolves.
 */
export const CHAMP_LEDGER_NOT_YET_PRICED_CELL = "not yet priced";

/**
 * What a DCMP cell prints for a team outside the SIMULATED field (quick task
 * 261007-mxf). Before the championship starts, at a rewound stop or at Now, the
 * DCMP is simulated as if its field were the teams Locked or In range there; an
 * Out of range team is outside that field.
 *
 * The FOURTH empty reading, and each says something different: the em dash is
 * "not in the field", "not available" is a prediction attempted and refused,
 * "not yet priced" is no field to price over yet, and "out of range" is
 * outside the simulated Locked plus In range field.
 */
export const CHAMP_LEDGER_OUT_OF_RANGE_CELL = "out of range";

/**
 * The grand total's small line while the DCMP is not yet priced, and for a
 * team outside the simulated Locked plus In range field at a rewound stop or
 * at Now (quick tasks 261007-mxf and 261014-j4i), whose championship points are zero there.
 *
 * The figure above it is the DISTRICT grand total, which is a real number and a
 * true one; it is simply not the whole of what the column is named after. The
 * line says which, so the number is never mistaken for a complete one.
 */
export const CHAMP_LEDGER_DISTRICT_ONLY_LINE = "district only";

/**
 * The DCMP row's small line while a team's place in the field is still open:
 * the one chance, printed once, on the row LABEL rather than inside the four
 * cells (sketch 022 variant A).
 *
 * Clamped by the SAME pair `districtLedgerChanceLine` uses, for the same two
 * reasons, so the two lines can never disagree about what a printable chance
 * is. No tilde: a percentage on either Locks tab never carries one, and the
 * tilde marks this site's predictions and never a percentage (quick task
 * 261008-3il, reworded in 261014-jfx).
 */
export function champLedgerFieldChanceLine(chance: number): string {
  if (chance * 100 < DISTRICT_LEDGER_CHANCE_FLOOR_PERCENT) return `<${String(DISTRICT_LEDGER_CHANCE_FLOOR_PERCENT)}% to be there`;
  const percent = Math.min(Math.round(chance * 100), DISTRICT_LEDGER_CHANCE_CEILING_PERCENT);
  return `${String(percent)}% to be there`;
}

/** One source event on the District points row's small line. The stage is a KEY into `DISTRICT_LEDGER_STAGE_WORDS`, so the word is looked up here rather than assembled at a call site. */
export interface ChampLedgerSourceEntry {
  readonly eventName: string;
  readonly week: number | null;
  readonly stage: keyof typeof DISTRICT_LEDGER_STAGE_WORDS;
}

/**
 * The District points row's small line: every district event behind the row,
 * with its short name, its ONE-BASED week (260925-opv) and its stage word.
 *
 * The sketch's own example is "Bonney Lake Wk 1 · final". A row with no
 * district event at all returns the empty string, which the caller prints as
 * nothing rather than as an empty bullet.
 */
export function champLedgerDistrictSourceLine(entries: readonly ChampLedgerSourceEntry[]): string {
  return entries
    .map((entry) => {
      const name = districtLedgerShortEventName(entry.eventName);
      const week = entry.week === null ? "" : ` Wk ${String(entry.week + 1)}`;
      return `${name}${week} · ${DISTRICT_LEDGER_STAGE_WORDS[entry.stage]}`;
    })
    .join(" · ");
}

/**
 * The DCMP row's small line when the field is settled and priced: the
 * championship's WEEK and STAGE, and not its name.
 *
 * Sketch 022 is explicit that this row's line is "the DCMP stage, or the chance
 * of being in the field, or not in the field" — the name is already in the row
 * label beside it, and a District Championship's published name
 * ("Pacific Northwest FIRST District Championship") matches no shortening
 * template and wrapped to three lines on a phone when it was printed here.
 */
export function champLedgerDcmpStageLine(entry: { readonly week: number | null; readonly stage: keyof typeof DISTRICT_LEDGER_STAGE_WORDS }): string {
  const word = DISTRICT_LEDGER_STAGE_WORDS[entry.stage];
  return entry.week === null ? word : `Wk ${String(entry.week + 1)} · ${word}`;
}

// ---------------------------------------------------------------------------
// The simulated champ cutoff (quick task 260927-6bf)
//
// THE DISTRICT LOCKS TAB READS THESE TOO since quick task 261004-uw4: the two
// range call labels, the pending description, the pending figure and the no
// call reasons below. They keep the `CHAMP_LEDGER_` prefix
// and their text, because the champ suites pin both and the words are true of
// either tab's simulated line.
// ---------------------------------------------------------------------------

/**
 * THE TWO WITHHELD CHIPS, per Jacob's 2026-09-27 chip timing decision. While
 * the simulated line is still being computed, a contending team's chip reads
 * the neutral `pending` word; where no line can be drawn it reads `No call`.
 * Neither word says In range or Out of range, because neither side has been
 * called. Flat, and no dash character.
 */
export const CHAMP_LEDGER_RANGE_CALL_LABELS = {
  pending: "Pending",
  noCall: "No call",
} as const;

/** The withheld chips' accessible descriptions. The No call one is completed by the reason. */
export const CHAMP_LEDGER_RANGE_PENDING_DESCRIPTION =
  "The simulated cutoff is still running, so this team is not yet called in or out of range.";

/**
 * Each TERMINAL refusal, named. Printed after the stat line's figure and in
 * the No call chip's description, lower case so either can carry it.
 */
export const CHAMP_LEDGER_NO_CALL_REASONS = {
  noHistoryTable: "no earlier season to estimate the District Championship from",
  unpricedDcmp: "a team in the District Championship field has no priced championship points",
  noFieldChance: "a team's chance of reaching the District Championship could not be computed",
  runRefused: "the championship run could not be built at this position",
  teamsExcluded: "a team's grand total could not be built, so the run would rank a smaller field",
  noLine: "no run left a points slot to read a line at",
  workerError: "the simulation did not finish in this browser",
} as const;

/** The No call chip's accessible description: what it means, then why. */
export function champLedgerNoCallDescription(reason: keyof typeof CHAMP_LEDGER_NO_CALL_REASONS): string {
  return `No predicted cutoff can be drawn at this position: ${CHAMP_LEDGER_NO_CALL_REASONS[reason]}.`;
}

/** The stat line's figure while the simulated line is still being computed: a word, never a number. */
export const CHAMP_LEDGER_CUTOFF_PENDING_FIGURE = "pending";

/**
 * The DCMP row's small line for an ESTIMATED row: before the District
 * Championship starts, its points come from how teams at the same place in
 * past championship fields scored, not from any roster. Printed only when no
 * field chance line is.
 */
export const CHAMP_LEDGER_ESTIMATED_DCMP_LINE = "estimated from past District Championships";

// ---------------------------------------------------------------------------
// The verdict drawer (sketch 025 variant A, quick task 261006-lxp)
//
// What a blue cell opens on either Locks tab: an eyebrow, one headline
// sentence that answers what the click asked, two or three figure tiles, the
// note line, one chart and, for a total, one source line. No captions and no
// computation disclosure: the sketch dropped both on 2026-10-06.
//
// Flat third person. No dash character of any kind, except the en dash inside
// a printed numeric range.
// ---------------------------------------------------------------------------

/** The note under the tiles: what "likely" means, in the sketch's own words. */
export const DISTRICT_LEDGER_VERDICT_NOTE = "likely = 8 of 10 runs";

/** The figure tiles' labels. */
export const DISTRICT_LEDGER_VERDICT_TILE_LABELS = {
  median: "median",
  likely: "likely",
  cutoff: "cutoff",
  mostLikely: "most likely",
  chanceOfPoints: "chance of points",
} as const;

/**
 * The Playoffs drawer's tile label for the finish it names (Jacob, 2026-10-14).
 * The headline follows the cell's best guess, and a picked finish can be the
 * best guess while not picked is the single largest outcome, so `most likely`
 * would sometimes be false there. Awards and Alliance selection keep it.
 */
export const DISTRICT_LEDGER_VERDICT_PLAYOFF_TILE_LABEL = "best guess";

/** The histogram legend's five keys. The cutoff and zone keys print only where their mark is drawn. */
export const DISTRICT_LEDGER_VERDICT_LEGEND = {
  bars: "how often each total came up",
  band: "likely range",
  tick: "median",
  cutoff: "cutoff",
  zone: "where the cutoff lands in 8 of 10 runs",
} as const;

/**
 * The cutoff tile's value where no cutoff is drawn and no figure exists. With
 * the pending figure and the unavailable word, these are the only place the
 * retired absence captions survive: as one word on the tile.
 */
export const DISTRICT_LEDGER_VERDICT_CUTOFF_TILE_WORDS = {
  capacityUnknown: "not published",
  absent: "none",
} as const;

/** The eyebrow's cell titles, each equal to its column label. */
export const DISTRICT_LEDGER_VERDICT_CELL_TITLES = {
  grandTotal: "Grand total",
  eventTotal: "Event total",
  qual: "Qualification",
  alliance: "Alliance selection",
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

/** A subtotal's source line names each category by the sketch's own short chip word. */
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

/**
 * What a grand total drawer's headline answers "am I in" with: a printed
 * chance, one of the five settled or withheld states, or `open` where the tab
 * prints neither a chance nor a guarantee.
 */
export type LedgerGrandVerdict =
  | { readonly kind: "chance"; readonly chance: number }
  | { readonly kind: "qualified" | "lockedOut" | "declined" | "pending" | "noCall" | "open" };

/**
 * A chance as a count of runs out of a hundred, clamped by the SAME two
 * limits the Status cell's chance line uses, so the headline and the cell can
 * never print different numbers. The floor is tested before rounding, exactly
 * as `districtLedgerChanceLine` tests it.
 */
export function districtLedgerVerdictRuns(chance: number): string {
  if (chance * 100 < DISTRICT_LEDGER_CHANCE_FLOOR_PERCENT) return `fewer than ${String(DISTRICT_LEDGER_CHANCE_FLOOR_PERCENT)}`;
  return String(Math.min(Math.round(chance * 100), DISTRICT_LEDGER_CHANCE_CEILING_PERCENT));
}

/** The median tile: a tilde and a whole number, never below zero. */
export function districtLedgerVerdictMedian(p50: number): string {
  return `~${String(Math.round(Math.max(0, p50)))}`;
}

/** The likely tile: whole numbers with an en dash, never below zero. */
export function districtLedgerVerdictLikelyRange(p10: number, p90: number): string {
  return `${String(Math.round(Math.max(0, p10)))}–${String(Math.round(Math.max(0, p90)))}`;
}

/** A likely headline over one noun's points. */
export function districtLedgerVerdictLikelyHeadline(p10: number, p90: number, noun: string): string {
  return `Likely ${districtLedgerVerdictLikelyRange(p10, p90)} ${noun} points.`;
}

/**
 * The grand total's headline. `open` is this plan's own arm for a team with no
 * printed chance and no guarantee (capacity unpublished, or the chance run not
 * landed): the sketch never drew it, and the likely range is the honest answer
 * left.
 */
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
  return `In the field in ${districtLedgerVerdictRuns(fieldChance)} of 100 runs, and ~${String(Math.round(Math.max(0, p50)))} points if there.`;
}

/** The Qualification headline where the median sits at the cap. */
export function districtLedgerVerdictCapHeadline(ceiling: number, massAtCeiling: number): string {
  return `Finishes quals at the ${String(ceiling)} point cap in ${String(Math.round(100 * massAtCeiling))} of 100 runs.`;
}

/** An outcome cell's headline: the likeliest outcome, unclamped, because the rows are counts. */
export function districtLedgerVerdictOutcomeHeadline(label: string, chance: number): string {
  return `${label} in ${String(districtLedgerOutcomeRunCount(chance))} of 100 runs.`;
}

/** The chance of points tile: the cell's own chance, capped at 99 with no tilde (quick task 261008-3il). */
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
  return `cutoff ${figure}`;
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
