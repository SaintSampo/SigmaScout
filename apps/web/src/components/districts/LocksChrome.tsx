import { useState } from "react";
import { FilterChips } from "@/components/kit/FilterChips";
import { Surface } from "@/components/kit/Surface";
import { CutoffStatLine } from "./LedgerParts.js";
import type { DistrictLedgerShownState } from "./districtFieldOverlay.js";
import type { LedgerCutoffView } from "./predictedCutoff.js";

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

/** The words on the dashed band that marks the cutoff zone among the open teams. It never names one total as enough. */
export function ZoneWords({ zone }: { zone: NonNullable<CutoffZone> }) {
  return (
    <>
      <span className="font-semibold">The line will land somewhere around here.</span> {zone.low === zone.high ? "" : `Our guess is ${zone.low} to ${zone.high} points. `}It can move, so no point total is safe until a team shows Locked.
    </>
  );
}

export type TeamCounts = Readonly<Record<TeamGroup, number>>;

export function countTeams(teams: readonly { readonly group: TeamGroup }[]): Record<TeamGroup, number> {
  const counts: Record<TeamGroup, number> = { locked: 0, open: 0, out: 0 };
  for (const team of teams) counts[team.group] += 1;
  return counts;
}

/** Find a team, and choose which of the three groups to show. */
export function LocksToolbar({ query, onQueryChange, filter, onFilterChange, counts }: { query: string; onQueryChange: (value: string) => void; filter: TeamFilter; onFilterChange: (filter: TeamFilter) => void; counts: TeamCounts }) {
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
          { value: "all", label: "All", count: counts.locked + counts.open + counts.out },
          { value: "locked", label: "Locked", count: counts.locked },
          { value: "open", label: "Still open", count: counts.open },
          { value: "out", label: "Out", count: counts.out },
        ]}
      />
    </div>
  );
}

function Stat({ testId, label, value, unit, note, tone }: { testId: string; label: string; value: number; unit: string; note?: string; tone?: "locked" | "muted" }) {
  const ink = tone === "locked" ? "text-[var(--lock-status-locked-fg)]" : tone === "muted" ? "text-[var(--color-text-muted)]" : "";
  return (
    <Surface className="flex flex-col gap-0.5 px-[var(--spacing-md)] py-[var(--spacing-sm)]">
      <span className="text-[13px] text-[var(--color-text-muted)]">{label}</span>
      <span className={`text-[24px] leading-tight font-semibold tabular-nums ${ink}`}>
        <span data-testid={testId}>{value}</span> <span className="block text-[12px] font-normal text-[var(--color-text-muted)] md:inline md:text-[13px]">{unit}</span>
      </span>
      {note !== undefined && <span className="hidden text-[13px] text-[var(--color-text-muted)] md:block">{note}</span>}
    </Surface>
  );
}

/** Three counts and the line. The line is a range with a warning while predicted, one number once final. */
export function LocksStats({
  counts,
  lockedOnPoints,
  prequalified,
  capacity,
  cutoff,
}: {
  counts: TeamCounts;
  /** Teams locked into the district's own places. The tab above shows the same number. */
  lockedOnPoints: number;
  /** In by FIRST's own rule. They take no district places, so they are counted beside them. */
  prequalified: number;
  capacity: number | null;
  cutoff: LedgerCutoffView;
}) {
  return (
    <div data-testid="locks-stats" className="grid grid-cols-3 gap-[var(--spacing-sm)] lg:grid-cols-[repeat(3,minmax(0,0.7fr))_minmax(0,1.9fr)]">
      <Stat testId="locks-count-locked" label="Locked in" value={lockedOnPoints} unit={capacity === null ? "teams" : `of ${capacity} places`} note={prequalified > 0 ? `plus ${prequalified} prequalified by FIRST` : undefined} tone="locked" />
      <Stat testId="locks-count-open" label="Still open" value={counts.open} unit="teams" note="can still get in" />
      <Stat testId="locks-count-out" label="Out" value={counts.out} unit="teams" note="cannot get in" tone="muted" />
      <Surface className="col-span-3 flex flex-col justify-center gap-0.5 border-l-4 border-l-[var(--color-text-muted)] px-[var(--spacing-md)] py-[var(--spacing-sm)] [border-left-style:dashed] lg:col-span-1">
        <span className="text-[13px] text-[var(--color-text-muted)]">The line</span>
        <CutoffStatLine cutoff={cutoff} />
      </Surface>
    </div>
  );
}

/** What the plain numbers, the blue numbers and the green edge mean, in one line. */
export function LocksKey() {
  return (
    <div data-testid="locks-key" className="flex flex-wrap items-center gap-x-[var(--spacing-lg)] gap-y-[var(--spacing-xs)] text-[13px] text-[var(--color-text-muted)]">
      <span>
        <span className="font-semibold text-[var(--color-text-primary)]">151</span> A plain number is earned and final.
      </span>
      <span>
        <span className="rounded-md bg-[var(--tier-rare-bg)] px-1.5 py-px font-semibold text-[var(--tier-rare-fg)]">66 to 97</span> A blue number is our guess: the range 8 of 10 runs land in. Click it to see how it could turn out.
      </span>
      <span>
        <span aria-hidden="true" className="mr-1 inline-block h-3.5 w-1 bg-[var(--lock-status-locked-fg)] align-[-2px]" />A green edge marks a locked team.
      </span>
    </div>
  );
}
