import { useState, type ReactNode } from "react";
import { FilterChips } from "@/components/kit/FilterChips";
import { Surface } from "@/components/kit/Surface";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CutoffStatLine, LedgerRunProgressBar } from "./LedgerParts.js";
import {
  DISTRICT_LEDGER_CAVEAT,
  DISTRICT_LEDGER_KEY,
  DISTRICT_LEDGER_NO_MATCHES,
  DISTRICT_LEDGER_PROVENANCE,
  LOCKS_GROUP_LABELS,
  districtLedgerCutoffBandWords,
  locksFieldOverCapacityNote,
} from "./districtLedgerCopy.js";
import type { LedgerRunProgress } from "./ledgerRunProgress.js";
import { LocksMilestonePicker, type LocksMilestonePickerProps } from "./LocksMilestonePicker.js";
import type { DistrictLedgerShownState } from "../../../../../packages/client/locks/districtFieldOverlay.js";
import type { LedgerCutoffView } from "../../../../../packages/client/locks/predictedCutoff.js";

/** The three things a reader sorts teams into. Only `locked` is a promise. */
export type TeamGroup = "locked" | "open" | "out";
export type TeamFilter = "all" | TeamGroup;

export const TEAM_GROUPS: readonly TeamGroup[] = ["locked", "open", "out"];

/** Which group a shown status belongs to. A team with no call yet is still open. */
export function teamGroupOf(status: DistrictLedgerShownState | undefined): TeamGroup {
  if (status === "locked" || status === "prequalified") return "locked";
  if (status === "lockedOut" || status === "declined") return "out";
  return "open";
}

/** Where the predicted cutoff sits among the open teams, as a range of points. */
export type CutoffZone = { readonly low: number; readonly high: number } | undefined;

/** The zone a tab draws. A final cutoff is a fact and draws none. */
export function cutoffZoneOf(view: LedgerCutoffView): CutoffZone {
  if (view.cutoff.kind !== "predicted") return undefined;
  if (view.likely !== undefined) return { low: Math.round(view.likely.p10), high: Math.round(view.likely.p90) };
  return { low: Math.round(view.cutoff.points), high: Math.round(view.cutoff.points) };
}

/** What a team needs to be placed in the list. */
export interface PlacedTeam {
  readonly teamKey: string;
  readonly group: TeamGroup;
  /** Orders open teams and places them against the zone. */
  readonly median: number;
  readonly position: number;
}

export type LayoutItem<T> =
  | { readonly kind: "team"; readonly team: T; readonly inZone: boolean }
  | { readonly kind: "zone" }
  | { readonly kind: "more"; readonly group: TeamGroup; readonly left: number; readonly next: number };

/** How many rows one "Show more" adds. */
export const LAYOUT_PAGE_SIZE = 50;
/** A group this small is shown whole: folding ten rows saves nothing. */
const FOLD_ABOVE = 12;
/** How many locked teams show before "Show more" when every group is on screen. */
const LOCKED_PREVIEW = 10;
/** How many open teams show below the cutoff zone before "Show more". */
const BELOW_ZONE_PREVIEW = 5;

/**
 * The order and folding both Locks views share: locked, then open by likely
 * total (so the cutoff zone is one block), then out. The open group shows down
 * to just past the zone, so the line is on screen without a click.
 */
export function layoutTeams<T extends PlacedTeam>(teams: readonly T[], zone: CutoffZone, filter: TeamFilter, extra: Readonly<Record<TeamGroup, number>>): LayoutItem<T>[] {
  const byGroup: Record<TeamGroup, T[]> = { locked: [], open: [], out: [] };
  for (const team of teams) byGroup[team.group].push(team);
  byGroup.open.sort((a, b) => b.median - a.median || a.position - b.position);

  const open = byGroup.open;
  // The zone runs from the first open team at or under its top down to its bottom.
  const zoneStart = zone === undefined ? -1 : open.findIndex((team) => team.median <= zone.high);
  const zoneEnd = zone === undefined || zoneStart === -1 ? -1 : open.findLastIndex((team) => team.median >= zone.low);

  function baseCount(group: TeamGroup): number {
    const size = byGroup[group].length;
    if (filter !== "all") return LAYOUT_PAGE_SIZE;
    if (size <= FOLD_ABOVE) return size;
    if (group === "locked") return LOCKED_PREVIEW;
    if (group === "out") return 0;
    return zoneStart === -1 ? LAYOUT_PAGE_SIZE : Math.max(zoneEnd, zoneStart) + 1 + BELOW_ZONE_PREVIEW;
  }

  const items: LayoutItem<T>[] = [];
  for (const group of TEAM_GROUPS) {
    if (filter !== "all" && filter !== group) continue;
    const rows = byGroup[group];
    const count = Math.min(rows.length, baseCount(group) + extra[group]);
    rows.slice(0, count).forEach((team, index) => {
      if (group === "open" && index === zoneStart) items.push({ kind: "zone" });
      items.push({ kind: "team", team, inZone: group === "open" && zoneStart !== -1 && index >= zoneStart && index <= zoneEnd });
    });
    const left = rows.length - count;
    // Every open team sits above the zone, so the line goes after the last.
    if (group === "open" && zone !== undefined && rows.length > 0 && zoneStart === -1 && left === 0) items.push({ kind: "zone" });
    if (left > 0) items.push({ kind: "more", group, left, next: Math.min(LAYOUT_PAGE_SIZE, left) });
  }
  return items;
}

/** The layout plus the "Show more" state behind it. */
export function useTeamLayout<T extends PlacedTeam>(teams: readonly T[], zone: CutoffZone, filter: TeamFilter): { items: LayoutItem<T>[]; showMore: (group: TeamGroup) => void } {
  const [extra, setExtra] = useState<Record<TeamGroup, number>>({ locked: 0, open: 0, out: 0 });
  return {
    items: layoutTeams(teams, zone, filter, extra),
    showMore: (group) => setExtra((previous) => ({ ...previous, [group]: previous[group] + LAYOUT_PAGE_SIZE })),
  };
}

const MORE_WORDS: Record<TeamGroup, (left: number, next: number) => string> = {
  locked: (left, next) => (next < left ? `Show the next ${next} locked teams · ${left} not shown` : `Show the other ${left} locked teams`),
  open: (left, next) => (next < left ? `Show the next ${next} teams still open · ${left} not shown` : `Show the other ${left} teams still open`),
  out: (left, next) => (next < left ? `Show the next ${next} teams that are out · ${left} not shown` : `Show the other ${left} teams that are out`),
};

/** The words on a "Show more" row. */
export function moreWords(group: TeamGroup, left: number, next: number): string {
  return MORE_WORDS[group](left, next);
}

/** The words on the dashed band. The zone runs from the 10th to the 90th percentile of the simulated cutoff, so 8 in 10 runs land inside it. */
export function ZoneWords({ zone }: { zone: NonNullable<CutoffZone> }) {
  const words = districtLedgerCutoffBandWords(zone.low, zone.high);
  return (
    <>
      <span className="font-semibold">{words.lead}</span>
      {words.rest}
    </>
  );
}

export type TeamCounts = Readonly<Record<TeamGroup, number>>;

export function countTeams(teams: readonly { readonly group: TeamGroup }[]): Record<TeamGroup, number> {
  const counts: Record<TeamGroup, number> = { locked: 0, open: 0, out: 0 };
  for (const team of teams) counts[team.group] += 1;
  return counts;
}

/**
 * What to say about the Still open teams when nothing is left to play: every total in the
 * district is final, so the only thing keeping them open is a tie on the cutoff. `undefined`
 * while any team can still earn points, and when the open teams are not level.
 */
export function openGroupNote(teams: readonly { readonly group: TeamGroup; readonly hasOpenCategory: boolean; readonly projection: number }[]): string | undefined {
  const open = teams.filter((team) => team.group === "open");
  if (open.length < 2 || teams.some((team) => team.hasOpenCategory)) return undefined;
  const totals = new Set(open.map((team) => Math.round(team.projection)));
  if (totals.size !== 1) return undefined;
  return `tied on ${String([...totals][0])} points, FIRST's tiebreakers decide`;
}

/** Find a team, and choose which of the three groups to show. A phone drops the counts from the pills: the line under them carries the same numbers, and four counted pills do not fit. */
export function LocksToolbar({ query, onQueryChange, filter, onFilterChange, counts, isMobile = false }: { query: string; onQueryChange: (value: string) => void; filter: TeamFilter; onFilterChange: (filter: TeamFilter) => void; counts: TeamCounts; isMobile?: boolean }) {
  const count = (value: number) => (isMobile ? {} : { count: value });
  return (
    <div data-testid="locks-toolbar" className="flex flex-wrap items-center gap-[var(--spacing-sm)]">
      <input
        type="text"
        inputMode="numeric"
        aria-label="Find a team number"
        placeholder="Find a team number"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        className="tap-target w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-[var(--spacing-md)] md:min-h-9 md:w-52"
      />
      <FilterChips
        label="Show"
        value={filter}
        onChange={onFilterChange}
        options={[
          { value: "all", label: "All", ...count(counts.locked + counts.open + counts.out) },
          { value: "locked", label: LOCKS_GROUP_LABELS.locked, ...count(counts.locked) },
          { value: "open", label: LOCKS_GROUP_LABELS.open, ...count(counts.open) },
          { value: "out", label: LOCKS_GROUP_LABELS.out, ...count(counts.out) },
        ]}
      />
    </div>
  );
}

function Stat({ testId, label, value, unit, note, tone }: { testId: string; label: string; value: number; unit: string; note?: string; tone?: "locked" | "muted" }) {
  const ink = tone === "locked" ? "text-[var(--lock-status-locked-fg)]" : tone === "muted" ? "text-[var(--color-text-muted)]" : "";
  return (
    <Surface className="flex flex-col gap-0.5 px-[var(--spacing-md)] py-[var(--spacing-sm)]">
      <span className="text-role-small text-[var(--color-text-muted)]">{label}</span>
      <span className={`text-role-heading tabular-nums ${ink}`}>
        <span data-testid={testId}>{value}</span> <span className="text-role-small text-[var(--color-text-muted)]">{unit}</span>
      </span>
      {note !== undefined && <span className="text-role-small text-[var(--color-text-muted)]">{note}</span>}
    </Surface>
  );
}

/** Three counts and the cutoff. The cutoff is a range with a warning while predicted, one number once final. */
export function LocksStats({
  counts,
  openNote,
  lockedOnPoints,
  prequalified,
  capacity,
  cutoff,
  isMobile = false,
}: {
  counts: TeamCounts;
  /** See `openGroupNote`. Absent reads "can still get in". */
  openNote?: string | undefined;
  /** Teams locked into the district's own places. The tab above shows the same number. */
  lockedOnPoints: number;
  /** In by FIRST's own rule. They take no district places, so they are counted beside them. */
  prequalified: number;
  capacity: number | null;
  cutoff: LedgerCutoffView;
  isMobile?: boolean;
}) {
  // Once a championship is played, Locked counts the teams in its real field,
  // which can be bigger than the places first published. The two numbers then
  // describe different things, so they are not printed as "N of M".
  const fieldOverCapacity = capacity !== null && lockedOnPoints > capacity;
  const lockedUnit = capacity === null || fieldOverCapacity ? "teams" : `of ${capacity} places`;
  const lockedNote = fieldOverCapacity ? locksFieldOverCapacityNote(capacity) : prequalified > 0 ? `plus ${prequalified} prequalified by FIRST` : undefined;
  const cutoffCard = "flex flex-col justify-center border-l-4 border-l-[var(--color-text-muted)] px-[var(--spacing-md)] py-[var(--spacing-sm)] [border-left-style:dashed]";
  if (isMobile) {
    // One line of counts on a phone: three cards would push the list off the first screen.
    const part = "whitespace-nowrap";
    return (
      <div data-testid="locks-stats" className="flex flex-col gap-[var(--spacing-sm)]">
        <p className="flex flex-wrap gap-x-[var(--spacing-md)] gap-y-0.5 text-[length:var(--type-data)] text-[var(--color-text-muted)] tabular-nums">
          <span className={part}>
            <b className="font-semibold text-[var(--lock-status-locked-fg)]" data-testid="locks-count-locked">
              {lockedOnPoints}
            </b>{" "}
            locked{lockedUnit === "teams" ? "" : ` ${lockedUnit}`}
          </span>
          <span className={part}>
            <b className="font-semibold text-[var(--color-text-primary)]" data-testid="locks-count-open">
              {counts.open}
            </b>{" "}
            still open
          </span>
          <span className={part}>
            <b className="font-semibold text-[var(--color-text-primary)]" data-testid="locks-count-out">
              {counts.out}
            </b>{" "}
            out
          </span>
          {lockedNote !== undefined && <span className="text-role-small w-full">{lockedNote}</span>}
          {openNote !== undefined && (
            <span className="text-role-small w-full" data-testid="locks-open-note">
              Still open: {openNote}
            </span>
          )}
        </p>
        <Surface className={cutoffCard}>
          <CutoffStatLine cutoff={cutoff} />
        </Surface>
      </div>
    );
  }
  return (
    <div data-testid="locks-stats" className="grid grid-cols-3 gap-[var(--spacing-sm)] lg:grid-cols-[repeat(3,minmax(0,0.7fr))_minmax(0,1.9fr)]">
      <Stat testId="locks-count-locked" label="Locked in" value={lockedOnPoints} unit={lockedUnit} note={lockedNote} tone="locked" />
      <Stat testId="locks-count-open" label={LOCKS_GROUP_LABELS.open} value={counts.open} unit="teams" note={openNote ?? "can still get in"} />
      <Stat testId="locks-count-out" label={LOCKS_GROUP_LABELS.out} value={counts.out} unit="teams" note="out on points" tone="muted" />
      <Surface className={`col-span-3 lg:col-span-1 ${cutoffCard}`}>
        <CutoffStatLine cutoff={cutoff} />
      </Surface>
    </div>
  );
}

/** What the plain numbers and the blue numbers mean. Shown only while a blue number is on screen. */
export function LocksKey({ isMobile = false }: { isMobile?: boolean }) {
  const swatch = "rounded-md bg-[var(--tier-rare-bg)] px-1.5 py-px font-semibold text-[var(--tier-rare-fg)]";
  return (
    <div data-testid="locks-key" className="flex flex-wrap items-center gap-x-[var(--spacing-lg)] gap-y-[var(--spacing-xs)] text-role-small text-[var(--color-text-muted)]">
      {!isMobile && (
        <span>
          <span className="font-semibold text-[var(--color-text-primary)]">151</span> {DISTRICT_LEDGER_KEY.final}
        </span>
      )}
      <span>
        <span className={swatch}>66 to 97</span> {DISTRICT_LEDGER_KEY.open} {isMobile ? DISTRICT_LEDGER_KEY.openHintPhone : DISTRICT_LEDGER_KEY.openHintWide}
      </span>
    </div>
  );
}

/** The text columns (Team, Status, and Event or Source). Other headers are centred. */
const TEXT_COLUMN_INDEXES: ReadonlySet<number> = new Set([0, 1, 3]);

/**
 * The page both Locks tabs share: timeline, toolbar, counts, key, then the wide
 * table or the phone list, then the caveat. A tab supplies its rows and nothing else.
 */
export function LocksFrame<T extends PlacedTeam>({
  testId,
  caveatTestId,
  model,
  runProgress,
  view,
  stats,
  columns,
  renderTeam,
  renderList,
}: {
  testId: string;
  caveatTestId: string;
  model: {
    isMobile: boolean;
    query: string;
    setQuery: (value: string) => void;
    filter: TeamFilter;
    setFilter: (filter: TeamFilter) => void;
    search: { at?: string };
    timeline: LocksMilestonePickerProps["timeline"];
    milestoneEvents: LocksMilestonePickerProps["events"];
    positionIndex: number;
    changeAt: (id: string) => void;
  };
  runProgress: LedgerRunProgress | undefined;
  view: { counts: TeamCounts; openNote: string | undefined; visibleTeams: readonly unknown[]; showsGuess: boolean; zone: CutoffZone; layout: { items: LayoutItem<T>[]; showMore: (group: TeamGroup) => void } };
  stats: Omit<Parameters<typeof LocksStats>[0], "counts" | "isMobile">;
  columns: readonly string[];
  /** One team's table rows, with its drawer row when open. */
  renderTeam: (team: T) => ReactNode[];
  renderList: () => ReactNode;
}) {
  const { zone, layout } = view;
  return (
    <div className="flex flex-col gap-[var(--spacing-md)]" data-testid={testId}>
      <Surface className="flex flex-col gap-[var(--spacing-sm)] p-[var(--spacing-md)]" data-testid="district-ledger-controls">
        <LocksMilestonePicker timeline={model.timeline} events={model.milestoneEvents} at={model.search.at} positionIndex={model.positionIndex} onAtChange={model.changeAt} />
        {runProgress !== undefined && <LedgerRunProgressBar progress={runProgress} />}
      </Surface>
      <LocksToolbar query={model.query} onQueryChange={model.setQuery} filter={model.filter} onFilterChange={model.setFilter} counts={view.counts} isMobile={model.isMobile} />
      <LocksStats counts={view.counts} openNote={view.openNote} {...stats} isMobile={model.isMobile} />
      {view.showsGuess && <LocksKey isMobile={model.isMobile} />}
      {view.visibleTeams.length === 0 && <p className="text-[var(--color-text-muted)]">{DISTRICT_LEDGER_NO_MATCHES}</p>}
      {model.isMobile ? (
        renderList()
      ) : (
        // `bare`: one scroll box, which a wide screen drops so the header can stay in view (`theme.css`).
        <Surface className="locks-table-scroll w-full min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain">
          <Table bare className="district-ledger-table">
            <TableHeader>
              <TableRow>
                {columns.map((label, index) => (
                  <TableHead key={label} className={TEXT_COLUMN_INDEXES.has(index) ? undefined : "text-center"}>
                    {label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {layout.items.flatMap((item): ReactNode[] => {
                if (item.kind === "zone") {
                  return [
                    <TableRow key="zone" data-testid="ledger-zone" className="district-ledger-row--zone">
                      <TableCell colSpan={columns.length}>{zone !== undefined && <ZoneWords zone={zone} />}</TableCell>
                    </TableRow>,
                  ];
                }
                if (item.kind === "more") {
                  return [
                    <TableRow key={`more-${item.group}`} className="district-ledger-row--more">
                      <TableCell colSpan={columns.length}>
                        <button type="button" data-testid={`ledger-more-${item.group}`} onClick={() => layout.showMore(item.group)} className="font-semibold text-[var(--color-accent)] hover:underline">
                          {moreWords(item.group, item.left, item.next)}
                        </button>
                      </TableCell>
                    </TableRow>,
                  ];
                }
                return renderTeam(item.team);
              })}
            </TableBody>
          </Table>
        </Surface>
      )}
      <p className="text-[var(--color-text-muted)]" data-testid={caveatTestId}>
        {DISTRICT_LEDGER_CAVEAT} {DISTRICT_LEDGER_PROVENANCE}
      </p>
    </div>
  );
}
