import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DISTRICT_LEDGER_LEAD, DISTRICT_LEDGER_SECTIONS, type DistrictLedgerTable } from "./districtLedgerContent.js";

// A plain string, not `cn()`: tailwind-merge drops a text role class beside a `var()` colour class.
const PARAGRAPH_CLASS = "max-w-[72ch] text-role-body text-[var(--color-text-primary)]";

/** A small results table, matching the one in `AwardsPage.tsx`. */
function DistrictPointsTableBlock({ table }: { table: DistrictLedgerTable }) {
  return (
    <div className="min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain">
      <table data-slot="table" className="zebra-rows w-auto caption-top text-sm">
        {table.caption !== undefined && (
          <caption className="pb-1 text-left text-role-label text-[var(--color-text-muted)]">{table.caption}</caption>
        )}
        <TableHeader>
          <TableRow>
            {table.head.map((cell) => (
              <TableHead key={cell} className="text-role-label">
                {cell}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {table.rows.map((row) => (
            <TableRow key={row[0]}>
              {row.map((cell, index) => (
                <TableCell key={index} className={index > 0 && /\d/.test(cell) ? "numeric-cell" : "whitespace-normal"}>
                  {cell}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </table>
    </div>
  );
}

/** `/methodology/district-points`. All text comes from `districtLedgerContent.ts`. */
export function DistrictPointsPage() {
  return (
    <div className="flex flex-col gap-[var(--spacing-lg)]">
      <p className={PARAGRAPH_CLASS}>{DISTRICT_LEDGER_LEAD}</p>
      {DISTRICT_LEDGER_SECTIONS.map((section) => (
        <section key={section.id} id={section.id} className="flex flex-col gap-[var(--spacing-xs)]">
          <h2 className="text-role-heading text-[var(--color-text-primary)]">{section.heading}</h2>
          {section.paragraphs.map((paragraph, index) => (
            <p key={index} className={PARAGRAPH_CLASS}>
              {paragraph}
            </p>
          ))}
          {section.table !== undefined && <DistrictPointsTableBlock table={section.table} />}
        </section>
      ))}
    </div>
  );
}
