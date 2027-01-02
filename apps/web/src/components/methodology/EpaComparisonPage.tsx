import type { ReactNode } from "react";
import { Surface } from "@/components/kit/Surface";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  EPA_COMPARISON_LEAD,
  EPA_DIFFERENCE_NOTE_LABEL,
  EPA_DIFFERENCE_ROWS,
  EPA_DIFFERENCE_SECTION_HEADING,
  EPA_DIFFERENCE_SIGMASCOUT_LABEL,
  EPA_DIFFERENCE_STATBOTICS_LABEL,
  EPA_HEAD_TO_HEAD_INTRO,
  EPA_HEAD_TO_HEAD_SECTION_HEADING,
  EPA_SAME_ROWS,
  EPA_SAME_SECTION_HEADING,
  sigmascoutMeasuredSentence,
  statboticsPulledSentence,
  type EpaDifferenceRowId,
} from "./epaComparisonContent.js";
import type { EpaComparisonArtifact } from "../../../../../packages/wire/pageArtifacts.js";

/**
 * `/methodology/epa-vs-statbotics`. The route fetches; static prose renders at
 * once and only the `results` slot waits for data. The artifact's `agreement`
 * array is deliberately not shown.
 */

const SAME_PARAGRAPH_TESTID = "epa-comparison-same-paragraph";
const DIFFERENCE_TABLE_TESTID = "epa-comparison-difference-table";
const HEAD_TO_HEAD_TABLE_TESTID = "epa-comparison-head-to-head-table";
const PROVENANCE_TESTID = "epa-comparison-provenance";
const STATBOTICS_PULLED_TESTID = "epa-comparison-statbotics-pulled";

export function epaDifferenceRowTestId(id: EpaDifferenceRowId): string {
  return `epa-difference-row-${id}`;
}

/** Null renders as an empty string, so no dash can reach the page. */
function formatFourDecimals(value: number | null): string {
  return value === null ? "" : value.toFixed(4);
}

/**
 * On a phone each row stacks: the topic, then each column under its own small
 * label (drawn from `data-label`, so the cell text stays the content string).
 */
const PROSE_CELL_CLASS =
  "min-w-[11rem] whitespace-normal text-left! align-top text-role-body text-[var(--color-text-primary)] max-md:block max-md:py-1 max-md:before:block max-md:before:text-[length:var(--type-label)] max-md:before:font-semibold max-md:before:text-[var(--color-text-muted)] max-md:before:content-[attr(data-label)]";

export interface EpaComparisonPageProps {
  readonly results: ReactNode;
}

export function EpaComparisonPage({ results }: EpaComparisonPageProps) {
  return (
    <div className="flex flex-col gap-[var(--spacing-lg)]">
      <p className="max-w-[72ch] text-role-body text-[var(--color-text-primary)]">{EPA_COMPARISON_LEAD}</p>

      <section id="how-much-it-matters" className="flex flex-col gap-[var(--spacing-sm)]">
        <h2 className="text-role-heading text-[var(--color-text-primary)]">{EPA_HEAD_TO_HEAD_SECTION_HEADING}</h2>
        <p className="max-w-[72ch] text-role-body text-[var(--color-text-primary)]">{EPA_HEAD_TO_HEAD_INTRO}</p>
        {results}
      </section>

      <section id="same-on-both-sites" className="flex flex-col gap-[var(--spacing-sm)]">
        <h2 className="text-role-heading text-[var(--color-text-primary)]">{EPA_SAME_SECTION_HEADING}</h2>
        <Surface data-testid={SAME_PARAGRAPH_TESTID} className="max-w-[860px]">
          <dl className="grid grid-cols-1 md:grid-cols-[190px_minmax(0,1fr)]">
            {EPA_SAME_ROWS.map((row) => (
              <div key={row.topic} className="grid grid-cols-subgrid gap-x-[var(--spacing-md)] border-t border-[var(--color-border)] px-[var(--spacing-md)] py-[var(--spacing-sm)] first:border-t-0 md:col-span-2">
                <dt className="font-semibold">{row.topic}</dt>
                <dd className="text-role-body">{row.fact}</dd>
              </div>
            ))}
          </dl>
        </Surface>
      </section>

      <section id="where-they-differ" className="flex flex-col gap-[var(--spacing-sm)]">
        <h2 className="text-role-heading text-[var(--color-text-primary)]">{EPA_DIFFERENCE_SECTION_HEADING}</h2>
        <div data-testid={DIFFERENCE_TABLE_TESTID} className="min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain">
          <Table bare className="zebra-rows w-auto caption-bottom max-md:block max-md:w-full">
            <TableHeader className="max-md:sr-only">
              <TableRow>
                <TableHead className="text-role-label">
                  <span className="sr-only">Topic</span>
                </TableHead>
                <TableHead className="text-role-label text-left!">{EPA_DIFFERENCE_STATBOTICS_LABEL}</TableHead>
                <TableHead className="text-role-label text-left!">{EPA_DIFFERENCE_SIGMASCOUT_LABEL}</TableHead>
                <TableHead className="text-role-label text-left!">{EPA_DIFFERENCE_NOTE_LABEL}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="max-md:block">
              {EPA_DIFFERENCE_ROWS.map((row) => (
                <TableRow key={row.id} data-testid={epaDifferenceRowTestId(row.id)} className="max-md:block max-md:py-[var(--spacing-sm)]">
                  <th scope="row" className="p-2 text-left align-top text-role-body font-semibold whitespace-nowrap text-[var(--color-text-primary)] max-md:block max-md:pb-0">
                    {row.topic}
                  </th>
                  <TableCell data-label={EPA_DIFFERENCE_STATBOTICS_LABEL} className={PROSE_CELL_CLASS}>{row.statbotics}</TableCell>
                  <TableCell data-label={EPA_DIFFERENCE_SIGMASCOUT_LABEL} className={PROSE_CELL_CLASS}>{row.sigmascout}</TableCell>
                  <TableCell data-label={EPA_DIFFERENCE_NOTE_LABEL} className={PROSE_CELL_CLASS}>{row.note}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>
    </div>
  );
}

export interface EpaHeadToHeadResultsProps {
  readonly artifact: EpaComparisonArtifact;
}

export function EpaHeadToHeadResults({ artifact }: EpaHeadToHeadResultsProps) {
  const headToHeadRows = artifact.headToHead.slice().sort((a, b) => a.season - b.season);
  const pulledSentence = statboticsPulledSentence(headToHeadRows.map((row) => row.statboticsCapturedAt));

  return (
    <>
      <div data-testid={HEAD_TO_HEAD_TABLE_TESTID} className="min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain">
        <Table bare className="zebra-rows w-auto caption-bottom">
          <TableHeader>
            <TableRow>
              <TableHead rowSpan={2} className="text-role-label align-bottom">
                Season
              </TableHead>
              <TableHead colSpan={2} className="text-role-label border-l text-center">
                SigmaScout EPA
              </TableHead>
              <TableHead colSpan={2} className="text-role-label border-l text-center">
                Statbotics EPA
              </TableHead>
            </TableRow>
            <TableRow>
              <TableHead className="text-role-label border-l">Winner accuracy</TableHead>
              <TableHead className="text-role-label">Brier score</TableHead>
              <TableHead className="text-role-label border-l">Winner accuracy</TableHead>
              <TableHead className="text-role-label">Brier score</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {headToHeadRows.map((row) => (
              <TableRow key={row.season}>
                <TableCell className="numeric-cell">{row.season}</TableCell>
                <TableCell className="numeric-cell border-l">{formatFourDecimals(row.ourWinnerAccuracy)}</TableCell>
                <TableCell className="numeric-cell">{formatFourDecimals(row.ourBrierScore)}</TableCell>
                <TableCell className="numeric-cell border-l">{formatFourDecimals(row.statboticsWinnerAccuracy)}</TableCell>
                <TableCell className="numeric-cell">{formatFourDecimals(row.statboticsBrierScore)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {pulledSentence !== "" && (
        <p data-testid={STATBOTICS_PULLED_TESTID} className="max-w-[72ch] text-role-body text-[var(--color-text-muted)]">
          {pulledSentence}
        </p>
      )}
      <div data-testid={PROVENANCE_TESTID} className="text-role-body text-[var(--color-text-muted)]">
        {sigmascoutMeasuredSentence(artifact.epaVersion, artifact.measuredAt)}
      </div>
    </>
  );
}

/** Placeholder for the results slot only. */
export function EpaHeadToHeadSkeleton() {
  return (
    <div className="flex flex-col gap-[var(--spacing-sm)]">
      <Skeleton className="h-40 w-full" />
      <Skeleton className="h-5 w-2/3" />
    </div>
  );
}

export {
  SAME_PARAGRAPH_TESTID as EPA_COMPARISON_SAME_PARAGRAPH_TESTID,
  DIFFERENCE_TABLE_TESTID as EPA_COMPARISON_DIFFERENCE_TABLE_TESTID,
  HEAD_TO_HEAD_TABLE_TESTID as EPA_COMPARISON_HEAD_TO_HEAD_TABLE_TESTID,
  PROVENANCE_TESTID as EPA_COMPARISON_PROVENANCE_TESTID,
  STATBOTICS_PULLED_TESTID as EPA_COMPARISON_STATBOTICS_PULLED_TESTID,
};
