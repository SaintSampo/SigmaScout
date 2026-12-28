import { Fragment, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { FilterChips } from "@/components/kit/FilterChips";
import { Surface } from "@/components/kit/Surface";
import { preserveSearch } from "@/lib/preserveSearch";
import type { PublishedAlgorithmId } from "../../../../../packages/harness/publishedAlgorithms.js";
import { DISTRICT_LEDGER_LIKELY_PREFIX, DISTRICT_LEDGER_PENDING_CELL, DISTRICT_LEDGER_UNAVAILABLE_CELL, districtLedgerFinalFigure } from "./districtLedgerCopy.js";
import type { DistrictLedgerShownState } from "./districtFieldOverlay.js";
import type { DistrictLedgerCell } from "./districtLedgerRows.js";
import type { DistrictCellPricing } from "./districtLedgerOutcomes.js";
import type { LedgerRunProgress } from "./ledgerRunProgress.js";
import { CutoffStatLine, FINAL_CELL_CLASS, LedgerRunProgressBar, OPEN_CELL_BOLD_CLASS, OPEN_CELL_CLASS, OPEN_CELL_SMALL_CLASS, openCellLines } from "./LedgerParts.js";
import type { LedgerCutoffView } from "./predictedCutoff.js";

/** One box as the list draws it: a grey earned figure, plain muted words, or a blue box that opens its detail. */
export type ListCell = { kind: "final"; text: string } | { kind: "words"; text: string } | { kind: "open"; id: string; bold: string; small: string | undefined };

/** One block inside an opened team: an event, or one of the championship tab's two sources. */
export interface ListSection {
  key: string;
  title: string;
  note?: string;
  total: ListCell;
  cells: readonly { label: string; cell: ListCell }[];
}

/** The three things a reader sorts teams into. Only `locked` is a promise. */
export type ListGroup = "locked" | "open" | "out";

export interface ListTeam {
  teamKey: string;
  teamNumber: number;
  nickname: string;
  position: number;
  group: ListGroup;
  /** In the field by FIRST's own rule, not on points. It sits with the locked teams and takes none of the district's places. */
  prequalified?: boolean;
  /** Points earned so far. Official, so it prints in plain ink. */
  earned: number;
  /** The team's likely season total as words ("55 to 74"), where it still has points to win. A guess, so it prints in blue. */
  likely?: string;
  /** The middle of that guess. It orders the open teams and places them against the cutoff zone. */
  median: number;
  /** The chance of getting in, 0 to 1, where the tab prints one. */
  chance?: number;
  /** The status chip and, under it, the chance line where there is one. */
  status: ReactNode;
  grand: ListCell;
  grandNote?: string;
  sections: readonly ListSection[];
  /** The detail for this team's open box, already built by the tab. */
  detail?: ReactNode;
  openCellId: string | undefined;
}

/** Which group a shown status belongs to. A team with no call yet is still open. */
export function listGroupOf(status: DistrictLedgerShownState | undefined): ListGroup {
  if (status === "locked" || status === "prequalified") return "locked";
  if (status === "lockedOut" || status === "declined") return "out";
  return "open";
}

/** The same words and figures the wide table's box prints for this cell. `grand` rounds a final total as the table's grand total does. */
export function listCell(cell: DistrictLedgerCell, options: { pricing?: DistrictCellPricing; least?: number | undefined; grand?: boolean } = {}): ListCell {
  if (cell.kind === "final") return { kind: "final", text: options.grand === true ? String(Math.round(cell.earned)) : districtLedgerFinalFigure(cell.earned, cell.upTo === true) };
  if (cell.kind === "unavailable") return { kind: "words", text: cell.pending === true ? DISTRICT_LEDGER_PENDING_CELL : DISTRICT_LEDGER_UNAVAILABLE_CELL };
  const lines = openCellLines(cell, options.pricing, options.least);
  return { kind: "open", id: cell.id, bold: lines.bold, small: lines.small };
}

/** A grand total's likely range as plain words for the list's own column: "298 to 313", or the one predicted figure where the range has no width. */
export function likelyTotalWords(grand: ListCell): string | undefined {
  if (grand.kind !== "open") return undefined;
  const prefix = `${DISTRICT_LEDGER_LIKELY_PREFIX} `;
  return grand.small?.startsWith(prefix) === true ? grand.small.slice(prefix.length) : grand.bold;
}

function Cell({ cell, openCellId, onToggle }: { cell: ListCell; openCellId: string | undefined; onToggle: (cellId: string) => void }) {
  if (cell.kind === "final") return <span className={FINAL_CELL_CLASS}>{cell.text}</span>;
  if (cell.kind === "words") return <span className="block text-center text-[13px] text-[var(--color-text-muted)]">{cell.text}</span>;
  return (
    <button type="button" data-cell="open" data-cell-id={cell.id} aria-expanded={openCellId === cell.id} onClick={() => onToggle(cell.id)} className={`${OPEN_CELL_CLASS} min-h-[44px]`}>
      <span className={OPEN_CELL_BOLD_CLASS}>{cell.bold}</span>
      {cell.small !== undefined && <span className={OPEN_CELL_SMALL_CLASS}>{cell.small}</span>}
    </button>
  );
}

/**
 * What an open team's Status column holds once it has a chance: the chance
 * alone. The table's In range and Out of range chips are left out here, since
 * the list already shows which side of the zone a team sits on.
 */
export function OpenChance({ line }: { line: string }) {
  return (
    <span data-testid="district-ledger-chance" className="font-semibold whitespace-nowrap tabular-nums">
      {line}
    </span>
  );
}

/** Where the predicted cutoff sits among the open teams: a likely range, or one position where the tab has no range to give. */
export type CutoffZone = { readonly low: number; readonly high: number } | undefined;

/** The zone the list draws, from the same cutoff view the stat line prints. A final cutoff is a fact and draws no zone. */
export function cutoffZoneOf(view: LedgerCutoffView): CutoffZone {
  if (view.cutoff.kind !== "predicted") return undefined;
  if (view.likely !== undefined) return { low: Math.round(view.likely.p10), high: Math.round(view.likely.p90) };
  return { low: Math.round(view.cutoff.points), high: Math.round(view.cutoff.points) };
}

const GROUP_ORDER: readonly ListGroup[] = ["locked", "open", "out"];
const GROUP_HEADING: Record<ListGroup, string> = { locked: "Locked", open: "Still open", out: "Out" };
const FILTER_LABEL: Record<ListGroup, string> = { locked: "Locked", open: "Open", out: "Out" };

/** How many rows one "Show more" adds. */
const PAGE_SIZE = 50;
/** With every group on screen, the locked group starts short so the open teams are not a long scroll away. */
const LOCKED_PREVIEW = 10;
/** How many open teams show below the cutoff zone before "Show more". */
const BELOW_ZONE_PREVIEW = 5;

const ROW_GRID = "grid-cols-[32px_minmax(0,1fr)_auto_16px] md:grid-cols-[40px_minmax(160px,1.5fr)_84px_112px_minmax(190px,1fr)_16px]";

/**
 * The Locks list: every team in three groups, locked first, then the teams
 * still open with the cutoff zone marked among them, then the teams that are
 * out. A row opens to the team's points, event by event, in the same grey
 * and blue boxes the full table uses. The tab builds every word and figure;
 * this only groups them and lays them out.
 *
 * Open teams are ordered by their likely total, so the zone is one unbroken
 * block. The zone never names one total as enough: it is a range, and its
 * own words say that only Locked is safe.
 */
export function LedgerList({
  teams,
  season,
  algorithm,
  onToggleCell,
  zone,
}: {
  teams: readonly ListTeam[];
  season: number;
  algorithm: PublishedAlgorithmId;
  onToggleCell: (teamNumber: number, cellId: string) => void;
  zone: CutoffZone;
}) {
  const [filter, setFilter] = useState<"all" | ListGroup>("all");
  const [openTeam, setOpenTeam] = useState<string | undefined>(() => teams.find((team) => team.openCellId !== undefined)?.teamKey);
  const [extra, setExtra] = useState<Record<ListGroup, number>>({ locked: 0, open: 0, out: 0 });

  const byGroup: Record<ListGroup, ListTeam[]> = { locked: [], open: [], out: [] };
  for (const team of teams) byGroup[team.group].push(team);
  byGroup.open.sort((a, b) => b.median - a.median || a.position - b.position);

  // The first open team at or under the top of the zone. Everything from it down to the bottom of the zone is "in the zone".
  const zoneStart = zone === undefined ? -1 : byGroup.open.findIndex((team) => team.median <= zone.high);
  const zoneEnd = zone === undefined || zoneStart === -1 ? -1 : byGroup.open.findLastIndex((team) => team.median >= zone.low);
  const inZone = (index: number): boolean => zoneStart !== -1 && index >= zoneStart && index <= zoneEnd;

  /** How many rows of a group show before its "Show more". */
  function baseCount(group: ListGroup): number {
    if (filter !== "all") return PAGE_SIZE;
    if (group === "locked") return LOCKED_PREVIEW;
    if (group === "out") return 0;
    // Enough open teams to reach the zone and a few past it, so the line is always on screen.
    return zoneStart === -1 ? PAGE_SIZE : Math.max(zoneEnd, zoneStart) + 1 + BELOW_ZONE_PREVIEW;
  }

  // With every group on screen an empty one is left out: "Still open · 0" is a heading over nothing.
  const shownGroups = GROUP_ORDER.filter((group) => (filter === "all" ? byGroup[group].length > 0 : filter === group));

  function renderRow(team: ListTeam, tinted: boolean): ReactNode {
    const open = openTeam === team.teamKey;
    const toggle = (cellId: string) => onToggleCell(team.teamNumber, cellId);
    return (
      <li key={team.teamKey} data-testid="ledger-list-row" data-team={team.teamKey} data-group={team.group} className={`border-t border-[var(--color-border)] ${tinted ? "bg-[var(--color-bg-inset)]" : ""}`}>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpenTeam(open ? undefined : team.teamKey)}
          className={`grid min-h-[52px] w-full items-center gap-x-[var(--spacing-sm)] px-[var(--spacing-md)] py-[var(--spacing-sm)] text-left md:gap-x-[var(--spacing-md)] ${ROW_GRID}`}
        >
          <span className="text-[13px] text-[var(--color-text-muted)] tabular-nums">{team.position}</span>
          <span className="flex min-w-0 flex-col">
            <span className="truncate">
              <span className="font-semibold tabular-nums">{team.teamNumber}</span> <span className="text-[var(--color-text-muted)]">{team.nickname}</span>
            </span>
            <span className="text-[13px] text-[var(--color-text-muted)] tabular-nums md:hidden">
              {Math.round(team.earned)} points{team.likely !== undefined && <span className="text-[var(--tier-rare-fg)]"> · likely {team.likely}</span>}
            </span>
          </span>
          <span className="hidden text-right font-semibold tabular-nums md:block">{Math.round(team.earned)}</span>
          <span className="hidden text-right text-[var(--tier-rare-fg)] tabular-nums md:block">{team.likely}</span>
          <span className="flex items-center gap-[var(--spacing-sm)]">
            {team.chance !== undefined && (
              <span aria-hidden="true" className="hidden h-2 min-w-8 flex-1 overflow-hidden rounded-full bg-[var(--color-bg-page)] md:block">
                {/* Never drawn full: a chance is never a promise. */}
                <span className="block h-2 rounded-full bg-[var(--color-text-muted)]" style={{ width: `${Math.min(99, Math.round(team.chance * 100))}%` }} />
              </span>
            )}
            {team.status}
          </span>
          <ChevronDown aria-hidden="true" className={`size-4 text-[var(--color-text-muted)] transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
        {open && (
          <div className="flex flex-col gap-[var(--spacing-md)] border-t border-[var(--color-border)] bg-[var(--color-bg-page)] px-[var(--spacing-md)] py-[var(--spacing-md)]">
            <div className="grid grid-cols-[minmax(0,1fr)_128px] items-center gap-x-[var(--spacing-md)] md:max-w-[420px]">
              <span className="flex flex-col">
                <span className="font-semibold">Grand total</span>
                {team.grandNote !== undefined && <span className="text-[13px] text-[var(--color-text-muted)]">{team.grandNote}</span>}
              </span>
              <Cell cell={team.grand} openCellId={team.openCellId} onToggle={toggle} />
            </div>
            <div className="grid gap-[var(--spacing-md)] md:grid-cols-2">
              {team.sections.map((section) => (
                <div key={section.key} className="flex flex-col gap-[var(--spacing-sm)] border-t border-[var(--color-border)] pt-[var(--spacing-md)]">
                  <div className="grid grid-cols-[minmax(0,1fr)_128px] items-center gap-x-[var(--spacing-md)]">
                    <span className="flex min-w-0 flex-col">
                      <span className="font-semibold">{section.title}</span>
                      {section.note !== undefined && section.note !== "" && <span className="text-[13px] text-[var(--color-text-muted)]">{section.note}</span>}
                    </span>
                    <Cell cell={section.total} openCellId={team.openCellId} onToggle={toggle} />
                  </div>
                  <div className="grid grid-cols-2 gap-[var(--spacing-sm)]">
                    {section.cells.map(({ label, cell }) => (
                      <div key={label} className="flex flex-col gap-0.5">
                        <span className="text-[12px] text-[var(--color-text-muted)]">{label}</span>
                        <Cell cell={cell} openCellId={team.openCellId} onToggle={toggle} />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            {/* The detail scrolls inside itself: its chart can be wider than a phone. */}
            {team.detail !== undefined && <div className="min-w-0 overflow-x-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)]">{team.detail}</div>}
            <Link to="/team/$teamNumber" params={{ teamNumber: String(team.teamNumber) }} search={{ year: season, algorithm, tab: "overview" }} className="tap-target inline-flex items-center font-semibold text-[var(--color-accent)] hover:underline">
              Open team {team.teamNumber}
            </Link>
          </div>
        )}
      </li>
    );
  }

  const zoneBanner = zone !== undefined && (
    <li key="zone" data-testid="ledger-list-zone" className="border-t-2 border-dashed border-[var(--color-text-muted)] bg-[var(--color-bg-inset)] px-[var(--spacing-md)] py-[var(--spacing-sm)] text-[14px]">
      <span className="font-semibold">The line will land somewhere around here.</span>{" "}
      {zone.low === zone.high ? "" : `Our guess is ${zone.low} to ${zone.high} points. `}It can move, so no point total is safe until a team shows Locked.
    </li>
  );

  return (
    <div className="flex min-w-0 flex-col gap-[var(--spacing-sm)]">
      <FilterChips
        label="Show"
        value={filter}
        onChange={setFilter}
        options={[{ value: "all", label: "All", count: teams.length }, ...GROUP_ORDER.map((group) => ({ value: group, label: FILTER_LABEL[group], count: byGroup[group].length }))]}
      />
      <Surface data-testid="ledger-list" className="overflow-hidden">
        <div className={`grid gap-x-[var(--spacing-sm)] bg-[var(--color-bg-inset)] px-[var(--spacing-md)] py-[var(--spacing-sm)] text-role-label text-[var(--color-text-muted)] md:gap-x-[var(--spacing-md)] ${ROW_GRID}`}>
          <span>#</span>
          <span>Team</span>
          <span className="hidden text-right md:block">Points now</span>
          <span className="hidden text-right md:block">Likely total</span>
          <span>Status</span>
          <span />
        </div>
        <ul>
          {shownGroups.map((group) => {
            const rows = byGroup[group];
            const count = Math.min(rows.length, baseCount(group) + extra[group]);
            const left = rows.length - count;
            return (
              <Fragment key={group}>
                {filter === "all" && (
                  <li data-testid={`ledger-list-group-${group}`} className="flex justify-between border-t border-[var(--color-border)] bg-[var(--color-bg-inset)] px-[var(--spacing-md)] py-[var(--spacing-xs)] text-role-label text-[var(--color-text-muted)]">
                    <span>
                      {GROUP_HEADING[group]} · {rows.length}
                    </span>
                    {group === "open" && rows.length > 0 && <span>by likely total</span>}
                  </li>
                )}
                {rows.slice(0, count).map((team, index) => (
                  <Fragment key={team.teamKey}>
                    {group === "open" && index === zoneStart && zoneBanner}
                    {renderRow(team, group === "open" && inZone(index))}
                  </Fragment>
                ))}
                {/* Every open team sits above the zone: the line falls after the last of them. */}
                {group === "open" && rows.length > 0 && zoneStart === -1 && left === 0 && zoneBanner}
                {left > 0 && (
                  <li className="border-t border-[var(--color-border)]">
                    <button type="button" onClick={() => setExtra({ ...extra, [group]: extra[group] + PAGE_SIZE })} className="tap-target w-full px-[var(--spacing-md)] py-[var(--spacing-sm)] text-left font-semibold text-[var(--color-accent)]">
                      {count === 0 ? `Show the ${left} teams that cannot get in` : `Show ${Math.min(PAGE_SIZE, left)} more · ${left} not shown`}
                    </button>
                  </li>
                )}
              </Fragment>
            );
          })}
        </ul>
      </Surface>
    </div>
  );
}

/** The card beside the list: how many teams are locked, out of how many places, and where the cutoff stands. */
function LocksSummary({ counts, prequalified, capacity, cutoff }: { counts: Record<ListGroup, number>; prequalified: number; capacity: number | null; cutoff: LedgerCutoffView }) {
  return (
    <Surface data-testid="locks-summary" className="flex flex-col gap-[var(--spacing-sm)] p-[var(--spacing-md)]">
      <div className="flex flex-col">
        <span className="text-role-hero text-[var(--lock-locked-fg,var(--color-accent))]">{counts.locked}</span>
        <span>{counts.locked === 1 ? "team is locked in." : "teams are locked in."} That is a guarantee.</span>
      </div>
      {capacity !== null && capacity > 0 && (
        <div aria-hidden="true" className="h-2.5 overflow-hidden rounded-full bg-[var(--color-bg-inset)]">
          <div className="h-2.5 rounded-full bg-[var(--color-accent)]" style={{ width: `${Math.min(100, ((counts.locked - prequalified) / capacity) * 100)}%` }} />
        </div>
      )}
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-[var(--spacing-md)] gap-y-[var(--spacing-xs)] text-[14px]">
        {capacity !== null && (
          <>
            <dt>Places in the field</dt>
            <dd className="text-right font-semibold tabular-nums">{capacity}</dd>
          </>
        )}
        {prequalified > 0 && (
          <>
            <dt>Of those, prequalified by FIRST</dt>
            <dd className="text-right font-semibold tabular-nums">{prequalified}</dd>
          </>
        )}
        <dt>Teams still open</dt>
        <dd className="text-right font-semibold tabular-nums">{counts.open}</dd>
        <dt>Teams that cannot get in</dt>
        <dd className="text-right font-semibold tabular-nums">{counts.out}</dd>
      </dl>
      <div className="border-t border-[var(--color-border)] pt-[var(--spacing-sm)]">
        <CutoffStatLine cutoff={cutoff} />
      </div>
    </Surface>
  );
}

/** What the words and colours on the list mean, in three lines. */
function LocksExplainer() {
  return (
    <Surface data-testid="locks-explainer" className="flex flex-col gap-[var(--spacing-sm)] p-[var(--spacing-md)] text-[14px]">
      <div>
        <span className="font-semibold">Locked</span> is proven. No result left to play can take the place away.
      </div>
      <div>
        <span className="font-semibold">A percent</span> is an estimate, from 1,000 plays of the rest of the season. It is never a promise and never shows 100%.
      </div>
      <div>
        <span className="font-semibold">Plain numbers</span> are official. <span className="font-semibold text-[var(--tier-rare-fg)]">Blue numbers</span> are a guess.
      </div>
      <Link to="/methodology/district-points" search={preserveSearch} className="font-semibold text-[var(--color-accent)] hover:underline">
        How this works
      </Link>
    </Surface>
  );
}

/**
 * One Locks tab as a reader first meets it: the summary beside the list on a
 * wide screen, above it on a narrow one. Rewinding the season is folded away
 * until asked for, and opens by itself when the page is already rewound.
 */
export function LocksListView({
  picker,
  rewound,
  progress,
  cutoff,
  capacity,
  query,
  onQueryChange,
  noMatches,
  onShowTable,
  ...list
}: Parameters<typeof LedgerList>[0] & {
  /** The rewind control, built by the tab. */
  picker: ReactNode;
  rewound: boolean;
  progress: LedgerRunProgress | undefined;
  cutoff: LedgerCutoffView;
  capacity: number | null;
  query: string;
  onQueryChange: (value: string) => void;
  /** The line to print when the team search matches nothing. */
  noMatches: string;
  /** Switches to the full table. Absent on a phone, which has no room for it. */
  onShowTable?: () => void;
}) {
  const counts: Record<ListGroup, number> = { locked: 0, open: 0, out: 0 };
  let prequalified = 0;
  for (const team of list.teams) {
    counts[team.group] += 1;
    if (team.prequalified === true) prequalified += 1;
  }
  return (
    <div className="flex flex-col gap-[var(--spacing-md)]">
      <Surface className="px-[var(--spacing-md)]">
        <details open={rewound || undefined} data-testid="locks-rewind">
          <summary className="tap-target flex cursor-pointer items-center justify-between gap-[var(--spacing-md)]">
            <span className="text-role-label text-[var(--color-text-muted)]">{rewound ? "Rewound to an earlier point in the season" : "Showing the standings as they are now"}</span>
            <span className="font-semibold text-[var(--color-accent)]">Rewind</span>
          </summary>
          <div className="pb-[var(--spacing-md)]">{picker}</div>
        </details>
        {progress !== undefined && (
          <div className="pb-[var(--spacing-sm)]">
            <LedgerRunProgressBar progress={progress} />
          </div>
        )}
      </Surface>
      <div className="flex flex-col items-start gap-[var(--spacing-lg)] lg:flex-row">
        <div className="flex w-full shrink-0 flex-col gap-[var(--spacing-md)] lg:w-[320px]">
          <LocksSummary counts={counts} prequalified={prequalified} capacity={capacity} cutoff={cutoff} />
          <div className="hidden lg:block">
            <LocksExplainer />
          </div>
        </div>
        <div className="flex w-full min-w-0 flex-1 flex-col gap-[var(--spacing-sm)]">
          <div className="flex flex-wrap items-center justify-between gap-[var(--spacing-sm)]">
            <input
              type="text"
              inputMode="numeric"
              aria-label="Find your team number"
              placeholder="Find your team number"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              className="tap-target w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-[var(--spacing-md)] md:min-h-9 md:w-60"
            />
            {onShowTable !== undefined && (
              <button type="button" data-testid="locks-show-table" onClick={onShowTable} className="font-semibold text-[var(--color-accent)] hover:underline">
                Full table
              </button>
            )}
          </div>
          {list.teams.length === 0 && <p className="text-[var(--color-text-muted)]">{noMatches}</p>}
          <LedgerList {...list} />
          <div className="lg:hidden">
            <LocksExplainer />
          </div>
        </div>
      </div>
    </div>
  );
}
