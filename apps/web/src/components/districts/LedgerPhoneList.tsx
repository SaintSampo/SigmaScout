import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { Surface } from "@/components/kit/Surface";
import type { PublishedAlgorithmId } from "../../../../../packages/harness/publishedAlgorithms.js";
import { DISTRICT_LEDGER_PENDING_CELL, DISTRICT_LEDGER_UNAVAILABLE_CELL, districtLedgerFinalFigure } from "./districtLedgerCopy.js";
import type { DistrictLedgerCell } from "./districtLedgerRows.js";
import type { DistrictCellPricing } from "./districtLedgerOutcomes.js";
import { FINAL_CELL_CLASS, OPEN_CELL_BOLD_CLASS, OPEN_CELL_CLASS, OPEN_CELL_SMALL_CLASS, openCellLines } from "./LedgerParts.js";

/** One box as the phone list draws it: a grey earned figure, plain muted words, or a blue box that opens its detail. */
export type PhoneCell = { kind: "final"; text: string } | { kind: "words"; text: string } | { kind: "open"; id: string; bold: string; small: string | undefined };

/** One block inside an opened team: an event, or one of the championship tab's two sources. */
export interface PhoneSection {
  key: string;
  title: string;
  note?: string;
  total: PhoneCell;
  cells: readonly { label: string; cell: PhoneCell }[];
}

export interface PhoneTeam {
  teamKey: string;
  teamNumber: number;
  nickname: string;
  position: number;
  /** Points earned so far. Official, so it prints in plain ink. */
  earned: number;
  /** The status chip and, under it, the chance line where there is one. */
  status: ReactNode;
  grand: PhoneCell;
  grandNote?: string;
  sections: readonly PhoneSection[];
  /** The detail for this team's open box, already built by the tab. */
  detail?: ReactNode;
  openCellId: string | undefined;
}

/** The same words and figures the wide table's box prints for this cell. `grand` rounds a final total as the table's grand total does. */
export function phoneCell(cell: DistrictLedgerCell, options: { pricing?: DistrictCellPricing; least?: number | undefined; grand?: boolean } = {}): PhoneCell {
  if (cell.kind === "final") return { kind: "final", text: options.grand === true ? String(Math.round(cell.earned)) : districtLedgerFinalFigure(cell.earned, cell.upTo === true) };
  if (cell.kind === "unavailable") return { kind: "words", text: cell.pending === true ? DISTRICT_LEDGER_PENDING_CELL : DISTRICT_LEDGER_UNAVAILABLE_CELL };
  const lines = openCellLines(cell, options.pricing, options.least);
  return { kind: "open", id: cell.id, bold: lines.bold, small: lines.small };
}

function Cell({ cell, openCellId, onToggle }: { cell: PhoneCell; openCellId: string | undefined; onToggle: (cellId: string) => void }) {
  if (cell.kind === "final") return <span className={FINAL_CELL_CLASS}>{cell.text}</span>;
  if (cell.kind === "words") return <span className="block text-center text-[13px] text-[var(--color-text-muted)]">{cell.text}</span>;
  return (
    <button type="button" aria-expanded={openCellId === cell.id} onClick={() => onToggle(cell.id)} className={`${OPEN_CELL_CLASS} min-h-[44px]`}>
      <span className={OPEN_CELL_BOLD_CLASS}>{cell.bold}</span>
      {cell.small !== undefined && <span className={OPEN_CELL_SMALL_CLASS}>{cell.small}</span>}
    </button>
  );
}

/** How many teams a phone shows before "Show more". A district can hold over 500. */
const PAGE_SIZE = 50;

/**
 * The Locks tables on a phone: one short row per team, in the table's own
 * order, so a reader can scan who is locked without scrolling sideways. A tap
 * opens the team's points, event by event, in the same grey and blue boxes
 * the wide table uses. The tab builds every word and figure; this only lays
 * them out.
 */
export function LedgerPhoneList({
  teams,
  season,
  algorithm,
  onToggleCell,
}: {
  teams: readonly PhoneTeam[];
  season: number;
  algorithm: PublishedAlgorithmId;
  onToggleCell: (teamNumber: number, cellId: string) => void;
}) {
  const [openTeam, setOpenTeam] = useState<string | undefined>(() => teams.find((team) => team.openCellId !== undefined)?.teamKey);
  const [shown, setShown] = useState(PAGE_SIZE);
  const page = teams.slice(0, shown);
  const left = teams.length - page.length;

  return (
    <Surface data-testid="ledger-phone-list" className="overflow-hidden">
      <div className="grid grid-cols-[32px_minmax(0,1fr)_auto] gap-x-[var(--spacing-sm)] bg-[var(--color-bg-inset)] px-[var(--spacing-md)] py-[var(--spacing-sm)] text-role-label text-[var(--color-text-muted)]">
        <span>#</span>
        <span>Team · points earned</span>
        <span>Status</span>
      </div>
      <ul>
        {page.map((team) => {
          const open = openTeam === team.teamKey;
          const toggle = (cellId: string) => onToggleCell(team.teamNumber, cellId);
          return (
            <li key={team.teamKey} data-team={team.teamKey} className="border-t border-[var(--color-border)]">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpenTeam(open ? undefined : team.teamKey)}
                className="grid min-h-[56px] w-full grid-cols-[32px_minmax(0,1fr)_auto_16px] items-center gap-x-[var(--spacing-sm)] px-[var(--spacing-md)] py-[var(--spacing-sm)] text-left"
              >
                <span className="text-[13px] text-[var(--color-text-muted)] tabular-nums">{team.position}</span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">
                    <span className="font-semibold tabular-nums">{team.teamNumber}</span> <span className="text-[var(--color-text-muted)]">{team.nickname}</span>
                  </span>
                  <span className="text-[13px] text-[var(--color-text-muted)] tabular-nums">{Math.round(team.earned)} points</span>
                </span>
                {team.status}
                <ChevronDown aria-hidden="true" className={`size-4 text-[var(--color-text-muted)] transition-transform ${open ? "rotate-180" : ""}`} />
              </button>
              {open && (
                <div className="flex flex-col gap-[var(--spacing-md)] bg-[var(--color-bg-page)] px-[var(--spacing-md)] py-[var(--spacing-md)]">
                  <div className="grid grid-cols-[minmax(0,1fr)_128px] items-center gap-x-[var(--spacing-md)]">
                    <span className="flex flex-col">
                      <span className="font-semibold">Grand total</span>
                      {team.grandNote !== undefined && <span className="text-[13px] text-[var(--color-text-muted)]">{team.grandNote}</span>}
                    </span>
                    <Cell cell={team.grand} openCellId={team.openCellId} onToggle={toggle} />
                  </div>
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
                  {/* The detail scrolls inside itself: its chart is wider than a phone. */}
                  {team.detail !== undefined && <div className="min-w-0 overflow-x-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)]">{team.detail}</div>}
                  <Link to="/team/$teamNumber" params={{ teamNumber: String(team.teamNumber) }} search={{ year: season, algorithm, tab: "overview" }} className="tap-target inline-flex items-center font-semibold text-[var(--color-accent)] hover:underline">
                    Open team {team.teamNumber}
                  </Link>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {left > 0 && (
        <button type="button" onClick={() => setShown(shown + PAGE_SIZE)} className="tap-target w-full border-t border-[var(--color-border)] px-[var(--spacing-md)] py-[var(--spacing-sm)] text-left font-semibold text-[var(--color-accent)]">
          Show {Math.min(PAGE_SIZE, left)} more · {left} not shown
        </button>
      )}
    </Surface>
  );
}
