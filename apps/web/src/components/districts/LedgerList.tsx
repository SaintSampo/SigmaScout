import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Surface } from "@/components/kit/Surface";
import type { PublishedAlgorithmId } from "../../../../../packages/wire/publishedAlgorithms.js";
import { DISTRICT_LEDGER_PENDING_CELL, DISTRICT_LEDGER_UNAVAILABLE_CELL, districtLedgerFinalFigure } from "./districtLedgerCopy.js";
import type { DistrictLedgerCell } from "../../../../../packages/client/locks/districtLedgerRows.js";
import type { DistrictCellPricing } from "../../../../../packages/client/locks/districtLedgerOutcomes.js";
import { openCellLines } from "./LedgerParts.js";
import { moreWords, useTeamLayout, ZoneWords, type CutoffZone, type PlacedTeam, type TeamFilter } from "./LocksChrome.js";

/** One box as the list draws it: an earned figure, plain muted words, or a blue number that opens its detail. */
export type ListCell = { kind: "final"; text: string } | { kind: "words"; text: string } | { kind: "open"; id: string; bold: string; small: string | undefined };

/** One event of a team, or one of the championship tab's two sources: its total and its four categories. */
export interface ListSection {
  key: string;
  title: string;
  note?: string;
  total: ListCell;
  /** Qualification, alliance pick, playoffs, awards, in that order. */
  cells: readonly ListCell[];
}

export interface ListTeam extends PlacedTeam {
  teamNumber: number;
  nickname: string;
  /** In the field by FIRST's own rule, not on points. It sits with the locked teams. */
  prequalified?: boolean;
  /** Points earned so far. Official, so it prints in plain ink. */
  earned: number;
  /** The team's likely season total as words ("55 to 74"), where it still has points to win. */
  likely?: string;
  /** The status chip, or the chance where the team is still open. */
  status: ReactNode;
  grand: ListCell;
  sections: readonly ListSection[];
  /** The detail for this team's open number, already built by the tab. */
  detail?: ReactNode;
  openCellId: string | undefined;
}

/** The same words and figures the wide table prints for this cell. `grand` rounds a final total as the table's season total does. */
export function listCell(cell: DistrictLedgerCell, options: { pricing?: DistrictCellPricing; least?: number | undefined; grand?: boolean } = {}): ListCell {
  if (cell.kind === "final") return { kind: "final", text: options.grand === true ? String(Math.round(cell.earned)) : districtLedgerFinalFigure(cell.earned, cell.upTo === true) };
  if (cell.kind === "unavailable") return { kind: "words", text: cell.pending === true ? DISTRICT_LEDGER_PENDING_CELL : DISTRICT_LEDGER_UNAVAILABLE_CELL };
  const lines = openCellLines(cell, options.pricing, options.least);
  return { kind: "open", id: cell.id, bold: lines.bold, small: lines.small };
}

/** A season total's likely range as plain words for the line under a team's name. */
export function likelyTotalWords(grand: ListCell): string | undefined {
  return grand.kind === "open" ? grand.bold : undefined;
}

const COLUMNS = "grid-cols-[minmax(0,1fr)_38px_38px_38px_38px_44px]";

function Cell({ cell, openCellId, onToggle }: { cell: ListCell; openCellId: string | undefined; onToggle: (cellId: string) => void }) {
  if (cell.kind === "final") return <span className="text-right font-semibold">{cell.text}</span>;
  if (cell.kind === "words") return <span className="text-right text-[11px] text-[var(--color-text-muted)]">{cell.text}</span>;
  return (
    <button
      type="button"
      data-cell="open"
      data-cell-id={cell.id}
      aria-expanded={openCellId === cell.id}
      onClick={() => onToggle(cell.id)}
      // A range is written short here ("15-20"): five number columns share a phone's width.
      className="-my-2 min-h-[44px] text-right text-[12px] font-semibold whitespace-nowrap text-[var(--tier-rare-fg)] aria-expanded:underline"
    >
      {cell.bold.replace(" to ", "-")}
    </button>
  );
}

/** The words on the link out of an open team. */
const TEAM_PAGE_LABEL = "Team page";

/**
 * The Locks table on a phone: one calm row per team (rank, team, status, points
 * earned, likely total). A tap opens the team's points by event and, where its
 * season total is still a guess, the detail for that total. The tab builds every
 * word; this only lays it out.
 */
export function LedgerList({
  teams,
  season,
  algorithm,
  onToggleCell,
  zone,
  filter,
}: {
  teams: readonly ListTeam[];
  season: number;
  algorithm: PublishedAlgorithmId;
  onToggleCell: (teamNumber: number, cellId: string) => void;
  zone: CutoffZone;
  filter: TeamFilter;
}) {
  const { items, showMore } = useTeamLayout(teams, zone, filter);
  // One team open at a time. A team whose detail is open in the URL is open too, so a shared link lands on it.
  const [openTeamKey, setOpenTeamKey] = useState<string | undefined>(undefined);

  return (
    <Surface data-testid="ledger-list" className="overflow-hidden">
      <ul>
        {items.map((item) => {
          if (item.kind === "zone") {
            return (
              <li key="zone" data-testid="ledger-list-zone" className="border-y-2 border-dashed border-[var(--color-text-muted)] bg-[var(--color-bg-inset)] px-[var(--spacing-md)] py-[var(--spacing-sm)] text-[13px]">
                {zone !== undefined && <ZoneWords zone={zone} />}
              </li>
            );
          }
          if (item.kind === "more") {
            return (
              <li key={`more-${item.group}`} className="border-t border-[var(--color-border)]">
                <button type="button" onClick={() => showMore(item.group)} className="tap-target w-full px-[var(--spacing-md)] py-[var(--spacing-sm)] text-left font-semibold text-[var(--color-accent)]">
                  {moreWords(item.group, item.left, item.next)}
                </button>
              </li>
            );
          }
          const { team } = item;
          const toggle = (cellId: string) => onToggleCell(team.teamNumber, cellId);
          const open = openTeamKey === team.teamKey || team.openCellId !== undefined;
          const toggleTeam = () => {
            // Opening a team whose total is a guess opens that total's detail; closing a team closes whatever detail it had open.
            if (open && team.openCellId !== undefined) toggle(team.openCellId);
            if (!open && team.grand.kind === "open") toggle(team.grand.id);
            setOpenTeamKey(open ? undefined : team.teamKey);
          };
          return (
            <li
              key={team.teamKey}
              data-testid="ledger-list-row"
              data-team={team.teamKey}
              data-group={team.group}
              className={`border-t border-[var(--color-border)] first:border-t-0 ${team.group === "out" ? "bg-[var(--color-bg-page)]" : ""}`}
              // The green edge marks a locked team, as in the wide table.
              style={{ borderLeft: `4px solid ${team.group === "locked" ? "var(--lock-status-locked-fg)" : "transparent"}` }}
            >
              <div className="relative flex min-h-[56px] items-center gap-[var(--spacing-sm)] py-[var(--spacing-sm)] pr-[var(--spacing-md)] pl-[calc(var(--spacing-md)-4px)]">
                {/* The whole row is the tap target. The button lies over the row, so the status chip stays plain markup. */}
                <button type="button" data-testid="ledger-list-toggle" aria-expanded={open} aria-label={`${String(team.teamNumber)} ${team.nickname}`} onClick={toggleTeam} className="absolute inset-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-accent)]" />
                <span className="w-6 shrink-0 text-[13px] text-[var(--color-text-muted)] tabular-nums">{team.position}</span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">
                    <span className="font-semibold tabular-nums">{team.teamNumber}</span> <span className="text-[var(--color-text-muted)]">{team.nickname}</span>
                  </span>
                  {/* "pts", not "points": the full word cuts a three digit likely range short on a phone. */}
                  <span className="truncate text-[12px] text-[var(--color-text-muted)] tabular-nums">
                    {Math.round(team.earned)} pts{team.likely !== undefined && <span className="text-[var(--tier-rare-fg)]"> · likely {team.likely}</span>}
                  </span>
                </span>
                {team.status}
                <svg viewBox="0 0 16 16" aria-hidden="true" className={`h-4 w-4 shrink-0 fill-none stroke-[var(--color-text-muted)] stroke-2 transition-transform ${open ? "rotate-180" : ""}`}>
                  <path d="M3 6l5 5 5-5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              {open && (
                <div className="flex flex-col gap-[var(--spacing-sm)] pr-[var(--spacing-md)] pb-[var(--spacing-md)] pl-[calc(var(--spacing-md)-4px)]">
                  <div className={`grid items-center gap-x-1 text-[13px] tabular-nums ${COLUMNS}`}>
                    <div className="contents text-[11px] font-semibold text-[var(--color-text-muted)]">
                      <span>Event</span>
                      <span className="text-right">Qual</span>
                      <span className="text-right">Pick</span>
                      <span className="text-right">Play</span>
                      <span className="text-right">Award</span>
                      <span className="text-right">Total</span>
                    </div>
                    {team.sections.map((section) => (
                      <div key={section.key} className="contents">
                        <span className="flex min-w-0 flex-col border-t border-dashed border-[var(--color-border)] py-1.5">
                          <span className="truncate font-medium">{section.title}</span>
                          {section.note !== undefined && section.note !== "" && <span className="truncate text-[11px] text-[var(--color-text-muted)]">{section.note}</span>}
                        </span>
                        {[...section.cells, section.total].map((cell, index) => (
                          <span key={index} className="grid items-center self-stretch border-t border-dashed border-[var(--color-border)] py-1.5">
                            <Cell cell={cell} openCellId={team.openCellId} onToggle={toggle} />
                          </span>
                        ))}
                      </div>
                    ))}
                    {team.grand.kind === "open" && (
                      <div className="contents">
                        <span className="border-t border-dashed border-[var(--color-border)] py-1.5 font-medium">Season total</span>
                        <span className="col-span-5 grid items-center justify-items-end self-stretch border-t border-dashed border-[var(--color-border)] py-1.5">
                          <Cell cell={team.grand} openCellId={team.openCellId} onToggle={toggle} />
                        </span>
                      </div>
                    )}
                  </div>
                  {/* The detail scrolls inside itself: its chart can be wider than a phone. */}
                  {team.detail !== undefined && <div className="min-w-0 overflow-x-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-[var(--spacing-sm)]">{team.detail}</div>}
                  <Link to="/team/$teamNumber" params={{ teamNumber: String(team.teamNumber) }} search={{ year: season, algorithm, tab: "overview" }} className="tap-target inline-flex items-center self-start font-semibold text-[var(--color-accent)]">
                    {TEAM_PAGE_LABEL}
                  </Link>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Surface>
  );
}
