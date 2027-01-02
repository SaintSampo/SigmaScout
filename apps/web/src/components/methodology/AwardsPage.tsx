import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  AWARDS_DISTRICT_NOTES,
  AWARDS_DISTRICT_STEPS,
  AWARDS_LEAD,
  AWARDS_SECTIONS,
  AWARDS_SLOTS_TABLE,
  AWARDS_WEIGHTS_TABLE,
  type AwardsTable,
} from "./awardsContent.js";
import { BarChart, Flow } from "./methodologyGraphics.js";

const PARAGRAPH_CLASS = "max-w-[72ch] text-role-body text-[var(--color-text-primary)]";

/** A column of figures sits right, a column of words left. The first column is always words. */
function isNumberColumn(table: AwardsTable, index: number): boolean {
  return index > 0 && table.rows.every((row) => /^[\d.,]+$/.test(row[index] ?? ""));
}

/** A small results table, matching the one in `EpaComparisonPage.tsx`. */
function AwardsTableBlock({ table }: { table: AwardsTable }) {
  return (
    <div className="min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain">
      <Table bare className="zebra-rows w-auto caption-top">
        {table.caption !== undefined && (
          <caption className="pb-1 text-left text-role-label text-[var(--color-text-muted)]">{table.caption}</caption>
        )}
        <TableHeader>
          <TableRow>
            {table.head.map((cell, index) => (
              <TableHead key={cell} className={`text-role-label ${isNumberColumn(table, index) ? "" : "text-left!"}`}>
                {cell}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {table.rows.map((row) => (
            <TableRow key={`${row[0]} ${row[1]}`}>
              {row.map((cell, index) => (
                <TableCell key={index} className={isNumberColumn(table, index) ? "numeric-cell" : "min-w-[8.5rem] whitespace-normal text-left!"}>
                  {cell}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** `/methodology/awards`. All text comes from `awardsContent.ts`. */
export function AwardsPage() {
  return (
    <div className="flex flex-col gap-[var(--spacing-lg)]">
      <p className={PARAGRAPH_CLASS}>{AWARDS_LEAD}</p>
      {AWARDS_SECTIONS.map((section) => (
        <section key={section.id} id={section.id} className="flex flex-col gap-[var(--spacing-sm)]">
          <h2 className="text-role-heading text-[var(--color-text-primary)]">{section.heading}</h2>
          {section.paragraphs.map((paragraph, index) => (
            <p key={index} className={PARAGRAPH_CLASS}>
              {paragraph}
            </p>
          ))}
          {section.subsections !== undefined && (
            // Two charts side by side on a wide screen keep the results above the fold.
            <div className="grid grid-cols-1 gap-[var(--spacing-lg)] md:grid-cols-2">
              {section.subsections.map((subsection) => (
                <section key={subsection.id} id={subsection.id} className="flex min-w-0 flex-col gap-[var(--spacing-xs)]">
                  <h3 className="text-role-body font-semibold text-[var(--color-text-primary)]">{subsection.heading}</h3>
                  {subsection.paragraphs.map((paragraph, index) => (
                    <p key={index} className={PARAGRAPH_CLASS}>
                      {paragraph}
                    </p>
                  ))}
                  <BarChart testId={`awards-chart-${subsection.id}`} groups={subsection.chart.groups} max={subsection.chart.max} caption={subsection.chart.caption} />
                </section>
              ))}
            </div>
          )}
          {section.id === "district-award-base-rates" && (
            <>
              <Flow testId="awards-district-flow" steps={AWARDS_DISTRICT_STEPS} />
              <AwardsTableBlock table={AWARDS_SLOTS_TABLE} />
              <AwardsTableBlock table={AWARDS_WEIGHTS_TABLE} />
              {AWARDS_DISTRICT_NOTES.map((note, index) => (
                <p key={index} className={PARAGRAPH_CLASS}>
                  {note}
                </p>
              ))}
            </>
          )}
        </section>
      ))}
    </div>
  );
}
