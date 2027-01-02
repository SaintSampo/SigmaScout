import { cn } from "@/lib/utils";
import { SkeletonRows } from "../Skeletons.js";
import { matchConfidencePercent } from "../../lib/predictionPercent.js";
// Shared with the team page's match table.
import {
  AllianceChip,
  AllianceRow,
  AxisHeader,
  CallBadge,
  formatScheduledTime,
  MATCH_AXIS_HEAD_CLASS,
  MATCH_HEAD_ROW_CLASS,
  MATCH_ROW_GRID_STYLE,
  matchBandSd,
  matchLabel,
  NoPrediction,
  PredictedScoreLine,
  ActualScoreLine,
} from "../team/MatchTable.js";
import { Link } from "@tanstack/react-router";
import { Surface } from "@/components/kit/Surface";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useIsMobile } from "@/lib/breakpoints";
import { isBonusRpCompLevel } from "../../../../../packages/core/rankingPoints/constants.js";
import { BonusKey } from "../team/BonusRpDots.js";
import { MatchCard, StripCaption } from "../team/MatchCard.js";
import { TeamLink } from "../team/TeamLink.js";
import { MATCH_GEOMETRY, PLOT_W, type AxisDomain } from "../team/matchAxis.js";
import type { PublishedAlgorithmId } from "../../../../../packages/wire/publishedAlgorithms.js";
import { rowPrediction, type EventMatchRow } from "../../../../../packages/client/eventMatchRows.js";

/**
 * The event's match table. It takes no team key on purpose, so it cannot favour
 * any team. All plot positions come from `matchAxis.ts`; write no `top` or
 * `left` literals here.
 */
export interface EventMatchTableProps {
  rows: readonly EventMatchRow[];
  domain: AxisDomain;
  season: number;
  /** Carried on roster links so the destination keeps the algorithm. */
  algorithm: PublishedAlgorithmId;
}

/** Shared by header and skeleton so their column counts agree. */
export const EVENT_MATCH_TABLE_COLUMN_COUNT = 6;

const EVENT_MATCH_TABLE_HEADERS = ["Match", "Actual", "Prediction", "Confidence", "", "Call"] as const;

function EventMatchRowView({ row, domain, tinted, season, algorithm }: { row: EventMatchRow; domain: AxisDomain; tinted: boolean; season: number; algorithm: PublishedAlgorithmId }) {
  // No prediction only if a schema change makes the fields optional, or an
  // artifact predates one.
  const prediction = rowPrediction(row);
  const confidence = prediction === undefined ? undefined : prediction.predictedWinner === "red" ? prediction.pRedWin : 1 - prediction.pRedWin;
  const winnerCorrect = row.played && prediction !== undefined && prediction.predictedWinner === row.actualWinner;
  const redLoses = row.played && row.actualWinner === "blue";
  const blueLoses = row.played && row.actualWinner === "red";

  return (
    <TableRow data-testid={`match-row-${row.matchKey}`} className={cn(tinted ? "match-row-tint" : "match-row-untinted")}>
      <TableCell className="px-[var(--spacing-sm)] py-[var(--spacing-xs)] align-top">
        <div className={cn("match-row-grid", "min-w-0")}>
          {/* Must not use the `.match-alliance-num*` classes: those mark roster links. */}
          <Link
            to="/match/$matchKey"
            params={{ matchKey: row.matchKey }}
            search={{ year: season, algorithm }}
            className={cn("text-role-label text-[var(--color-text-primary)] hover:underline", "match-row-grid__label")}
          >
            {matchLabel(row)}
          </Link>
          <span className={cn("numeric-cell text-role-body whitespace-nowrap text-[var(--color-text-primary)]", "match-row-grid__red")}>
            {/* `.match-alliance-nums--even` fixes the width so red and blue line up. */}
            <span className="match-alliance-nums match-alliance-nums--even">
              {row.redTeams.map((rosterKey) => (
                <TeamLink key={rosterKey} teamKey={rosterKey} season={season} algorithm={algorithm} className="hover:underline" />
              ))}
            </span>
          </span>
          <span className={cn("numeric-cell text-role-body whitespace-nowrap text-[var(--color-text-primary)]", "match-row-grid__blue")}>
            {/* Same fixed width as the red line. */}
            <span className="match-alliance-nums match-alliance-nums--even">
              {row.blueTeams.map((rosterKey) => (
                <TeamLink key={rosterKey} teamKey={rosterKey} season={season} algorithm={algorithm} className="hover:underline" />
              ))}
            </span>
          </span>
        </div>
      </TableCell>
      <TableCell data-testid={`actual-${row.matchKey}`} className="px-[var(--spacing-sm)] py-[var(--spacing-xs)] align-top">
        <div className="match-row-grid">
          {row.played ? (
            <>
              <span className="match-row-grid__red">
                <ActualScoreLine matchKey={row.matchKey} side="red" score={row.actualRedScore!} isLoser={redLoses} season={season} actualBonusRp={row.actualRedBonusRp} compLevel={row.compLevel} />
              </span>
              <span className="match-row-grid__blue">
                <ActualScoreLine matchKey={row.matchKey} side="blue" score={row.actualBlueScore!} isLoser={blueLoses} season={season} actualBonusRp={row.actualBlueBonusRp} compLevel={row.compLevel} />
              </span>
            </>
          ) : (
            <span className="match-row-grid__both text-role-body whitespace-nowrap text-[var(--color-text-primary)]">
              {row.sortTime !== undefined ? formatScheduledTime(row.sortTime) : ""}
            </span>
          )}
        </div>
      </TableCell>
      <TableCell data-testid={`predicted-score-${row.matchKey}`} className={cn("px-[var(--spacing-sm)] py-[var(--spacing-xs)] align-top", "match-table-rule")}>
        {prediction !== undefined && (
          <div className="match-row-grid">
            <span className="match-row-grid__red">
              <PredictedScoreLine matchKey={row.matchKey} side="red" score={prediction.predictedRedScore} variance={row.redMatchBandVariance} season={season} bonusRp={row.redBonusRp} compLevel={row.compLevel} />
            </span>
            <span className="match-row-grid__blue">
              <PredictedScoreLine matchKey={row.matchKey} side="blue" score={prediction.predictedBlueScore} variance={row.blueMatchBandVariance} season={season} bonusRp={row.blueBonusRp} compLevel={row.compLevel} />
            </span>
          </div>
        )}
      </TableCell>
      <TableCell data-testid={`confidence-${row.matchKey}`} className="px-[var(--spacing-sm)] py-[var(--spacing-xs)] align-top">
        <div className="match-row-grid">
          <span className="match-row-grid__both">
            {prediction === undefined || confidence === undefined ? (
              <NoPrediction matchKey={row.matchKey} />
            ) : (
              <span className="flex items-center gap-[var(--spacing-xs)]">
                <AllianceChip side={prediction.predictedWinner} />
                <span className="numeric-cell text-role-body whitespace-nowrap text-[var(--color-text-primary)]">{matchConfidencePercent(confidence)}%</span>
              </span>
            )}
          </span>
        </div>
      </TableCell>
      <TableCell className="px-[var(--spacing-sm)] py-[var(--spacing-xs)] pl-[var(--spacing-lg)] align-top">
        {/* Kept for an unpriced row so it keeps its height. */}
        <div className="relative" style={{ width: PLOT_W, height: MATCH_GEOMETRY.PLOT_H }}>
          {prediction !== undefined && (
            <>
              <AllianceRow
                matchKey={row.matchKey}
                side="red"
                predicted={prediction.predictedRedScore}
                sd={matchBandSd(row.redMatchBandVariance)}
                actual={row.played ? row.actualRedScore : undefined}
                yBand={MATCH_GEOMETRY.Y_RED}
                domain={domain}
                colorVar="var(--alliance-red)"
                softVar="var(--alliance-red-soft)"
              />
              <AllianceRow
                matchKey={row.matchKey}
                side="blue"
                predicted={prediction.predictedBlueScore}
                sd={matchBandSd(row.blueMatchBandVariance)}
                actual={row.played ? row.actualBlueScore : undefined}
                yBand={MATCH_GEOMETRY.Y_BLUE}
                domain={domain}
                colorVar="var(--alliance-blue)"
                softVar="var(--alliance-blue-soft)"
              />
            </>
          )}
        </div>
      </TableCell>
      <TableCell data-testid={`call-${row.matchKey}`} className="text-role-body px-[var(--spacing-sm)] py-[var(--spacing-xs)] align-top text-[var(--color-text-primary)]">
        <div className="match-row-grid">
          <span className="match-row-grid__both">
            <CallBadge played={row.played} coldStart={row.coldStart === true} winnerCorrect={winnerCorrect} />
          </span>
        </div>
      </TableCell>
    </TableRow>
  );
}

/** The shared axis header once, then one row per match in the caller's order. */
export function EventMatchTable({ rows, domain, season, algorithm }: EventMatchTableProps) {
  return (
    <Table bare style={{ borderCollapse: "separate", borderSpacing: 0, ...MATCH_ROW_GRID_STYLE }}>
      <TableHeader>
        <TableRow className={MATCH_HEAD_ROW_CLASS}>
          {/* No column is frozen. */}
          <TableHead>Match</TableHead>
          <TableHead>Actual</TableHead>
          <TableHead className="match-table-rule">Prediction</TableHead>
          <TableHead>Confidence</TableHead>
          <TableHead className={MATCH_AXIS_HEAD_CLASS}>
            <AxisHeader domain={domain} />
          </TableHead>
          <TableHead>Call</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row, index) => (
          <EventMatchRowView key={row.matchKey} row={row} domain={domain} tinted={index % 2 === 1} season={season} algorithm={algorithm} />
        ))}
      </TableBody>
    </Table>
  );
}

/**
 * A card per match on a phone, the table otherwise. Only one is rendered, since
 * an event can have over a hundred matches. `named={false}` leaves the match
 * name off the phone card.
 */
export function EventMatchList({ scrollTestId, named, ...table }: EventMatchTableProps & { scrollTestId: string; named?: boolean }) {
  const isMobile = useIsMobile();
  const bonusRows = table.rows.filter((row) => isBonusRpCompLevel(row.compLevel));
  if (isMobile) {
    return (
      <div className="flex flex-col gap-[var(--spacing-sm)]">
        <StripCaption hasBands={table.rows.some((row) => row.redMatchBandVariance !== undefined)} />
        <BonusKey season={table.season} actual={bonusRows.some((row) => row.played)} predicted={bonusRows.some((row) => !row.played)} />
        <Surface className="overflow-hidden">
          <ul className="[&>li:first-child]:border-t-0">
            {table.rows.map((row) => (
              <MatchCard key={row.matchKey} match={row} domain={table.domain} season={table.season} algorithm={table.algorithm} named={named} />
            ))}
          </ul>
        </Surface>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-[var(--spacing-sm)]">
      {/* `touch-pan-xy`: `touch-pan-x` would block vertical swipes that start on the table. */}
      <Surface data-testid={scrollTestId} className="min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain">
        <EventMatchTable {...table} />
      </Surface>
      {/* The table shows earned and predicted dots side by side. */}
      <BonusKey season={table.season} actual={bonusRows.some((row) => row.played)} predicted={bonusRows.length > 0} />
    </div>
  );
}

/** Pending state shaped like the table. */
export function EventMatchTableSkeleton({ rowCount }: { rowCount: number }) {
  return (
    <Table bare style={{ borderCollapse: "separate", borderSpacing: 0 }}>
      <TableHeader>
        <TableRow className={MATCH_HEAD_ROW_CLASS}>
          {EVENT_MATCH_TABLE_HEADERS.map((label, index) => (
            <TableHead key={index} className={label === "Prediction" ? "match-table-rule" : undefined}>
              {label}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        <SkeletonRows rows={rowCount} columns={EVENT_MATCH_TABLE_COLUMN_COUNT} />
      </TableBody>
    </Table>
  );
}
