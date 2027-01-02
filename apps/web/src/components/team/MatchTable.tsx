import { cn } from "@/lib/utils";
import { Rating } from "@/components/kit/Rating";
import { StatusChip } from "@/components/kit/StatusChip";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { BonusRpDots } from "./BonusRpDots.js";
import { Link } from "@tanstack/react-router";
import { TeamLink } from "./TeamLink.js";
import type { PublishedAlgorithmId } from "../../../../../packages/wire/publishedAlgorithms.js";
import { allianceMarkPositions, axisTicks, MATCH_GEOMETRY, MATCH_ROW_GRID, PLOT_W, scaleToPlot, teamRowPrediction, type AxisDomain, type TeamSeasonMatch } from "./matchAxis.js";
import { bonusRpForSeason, bonusStatesFromFlags } from "../../lib/bonusRp.js";
import { snapToDevicePixelPhase, useDevicePixelPhaseStep } from "../../lib/devicePixelGrid.js";
import { matchConfidencePercent } from "../../lib/predictionPercent.js";
import { sortTimeToEpochMs } from "../../../../../packages/client/eventMatchRows.js";
// `rankingPoints/constants.ts` has no runtime imports, so it is safe in the browser bundle (checked by `browserSafeSchemas.test.ts`).
import { isBonusRpCompLevel } from "../../../../../packages/core/rankingPoints/constants.js";

/** One event's matches on a shared axis. Vertical positions all come from `allianceMarkPositions` in `matchAxis.ts`. */
export interface MatchTableProps {
  matches: readonly TeamSeasonMatch[];
  domain: AxisDomain;
  teamKey: string;
  /** Picks the season's bonus RP set for the per match dots. */
  season: number;
  /** Carried onto team links so the reader's algorithm is kept. */
  algorithm: PublishedAlgorithmId;
}

const COMP_LEVEL_LABELS: Record<TeamSeasonMatch["compLevel"], string> = {
  qm: "Qual",
  ef: "Eighths",
  qf: "Quarterfinal",
  sf: "Semifinal",
  f: "Final",
};

/** Human label from `setNumber`/`matchNumber`, else the match key's suffix. */
export function matchLabel(match: Pick<TeamSeasonMatch, "compLevel" | "setNumber" | "matchNumber" | "matchKey">): string {
  const levelLabel = COMP_LEVEL_LABELS[match.compLevel];
  if (match.setNumber !== undefined && match.matchNumber !== undefined) {
    if (match.compLevel === "qm") {
      return `${levelLabel} ${match.matchNumber}`;
    }
    return `${levelLabel} ${match.setNumber}-${match.matchNumber}`;
  }
  const separatorIndex = match.matchKey.lastIndexOf("_");
  return separatorIndex === -1 ? match.matchKey : match.matchKey.slice(separatorIndex + 1);
}

/**
 * `Sat 10:32 AM PST` in the viewer's time zone. The artifact carries no event
 * time zone, so the zone is labelled to stop it reading as venue time.
 */
export function formatScheduledTime(sortTime: number): string {
  // `sortTime` is in seconds for some events and milliseconds for others.
  const epochMs = sortTimeToEpochMs(sortTime);
  const date = new Date(epochMs);
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(date);
  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short" }).format(date);
  return `${weekday} ${time}`;
}

export interface AllianceRowProps {
  matchKey: string;
  side: "red" | "blue";
  predicted: number;
  sd: number | undefined;
  actual: number | undefined;
  yBand: number;
  domain: AxisDomain;
  colorVar: string;
  softVar: string;
}

/** One alliance's band, tick and dot. Pass `actual={undefined}` for an unplayed match so no dot is drawn. */
export function AllianceRow({ matchKey, side, predicted, sd, actual, yBand, domain, colorVar, softVar }: AllianceRowProps) {
  const pos = allianceMarkPositions(yBand);
  const tickCentre = scaleToPlot(predicted, domain, PLOT_W);
  const tickStep = useDevicePixelPhaseStep();
  const testIdBase = `alliance-mark-${matchKey}-${side}`;

  let bandLeft: number | undefined;
  let bandWidth: number | undefined;
  if (sd !== undefined) {
    const lowLeft = scaleToPlot(predicted - sd, domain, PLOT_W);
    const highLeft = scaleToPlot(predicted + sd, domain, PLOT_W);
    bandLeft = lowLeft;
    bandWidth = highLeft - lowLeft;
  }

  const dotCentre = actual !== undefined ? scaleToPlot(actual, domain, PLOT_W) : undefined;

  return (
    <>
      {bandLeft !== undefined && bandWidth !== undefined && (
        <div
          data-testid={`${testIdBase}-band`}
          className="absolute rounded-sm"
          style={{ top: pos.bandTop, left: bandLeft, width: bandWidth, height: MATCH_GEOMETRY.BAND_H, background: softVar }}
        />
      )}
      <div
        data-testid={`${testIdBase}-tick`}
        className="absolute"
                // Snapped to device pixels so every tick draws at the same weight.
        style={{ top: pos.tickTop, left: snapToDevicePixelPhase(tickCentre - 1, tickStep), width: 2, height: MATCH_GEOMETRY.TICK_H, background: colorVar }}
      />
      {dotCentre !== undefined && (
        <div
          data-testid={`${testIdBase}-dot`}
          className="absolute rounded-full bg-white"
          style={{
            top: pos.dotTop,
            left: dotCentre - MATCH_GEOMETRY.DOT_H / 2,
            width: MATCH_GEOMETRY.DOT_H,
            height: MATCH_GEOMETRY.DOT_H,
            border: `3px solid ${colorVar}`,
          }}
        />
      )}
    </>
  );
}

export function AxisHeader({ domain }: { domain: AxisDomain }) {
  const ticks = axisTicks(domain);
  return (
    <div data-testid="axis-ticks" className="relative" style={{ width: PLOT_W, height: MATCH_GEOMETRY.TICK_H }}>
      {ticks.map((tick) => (
        <span
          key={tick}
          data-testid="axis-tick"
          className="numeric-cell text-role-label absolute -translate-x-1/2 text-[var(--color-text-muted)]"
          style={{ left: scaleToPlot(tick, domain, PLOT_W) }}
        >
          {tick}
        </span>
      ))}
    </div>
  );
}

/** Muted text for a row with no prediction, so it does not look like missing data. */
export function NoPrediction({ matchKey }: { matchKey: string }) {
  return (
    <span data-testid={`no-prediction-${matchKey}`} className="text-role-body whitespace-nowrap text-[var(--color-text-muted)]">
      No prediction
    </span>
  );
}

/** The predicted winner chip. */
export function AllianceChip({ side }: { side: "red" | "blue" }) {
  return <StatusChip tone={side}>{side === "red" ? "Red" : "Blue"}</StatusChip>;
}

/** Predicted score with bonus RP dots. Whole numbers only: the ± already shows a decimal would be false precision. */
export function PredictedScoreLine({
  matchKey,
  side,
  score,
  variance,
  season,
  bonusRp,
  compLevel,
}: {
  matchKey: string;
  side: "red" | "blue";
  score: number;
    /** Match Band variance. SPR only; without it the score shows with no ±. */
  variance: number | undefined;
  season: number;
    /** Predicted bonus probabilities, in the season's bonus order. Undefined when no Monte Carlo ran. */
  bonusRp: readonly number[] | undefined;
    /** Gates the dots: only qualification matches earn bonus RP. */
  compLevel: Parameters<typeof isBonusRpCompLevel>[0];
}) {
  const sd = variance === undefined ? undefined : Math.sqrt(Math.max(0, variance));
  return (
    <span className="flex items-center gap-[var(--spacing-xs)]">
            {/* Probabilities only: each dot picks its own tier. */}
      <BonusRpDots season={season} side={side} kind="predicted" matchKey={matchKey} probabilities={bonusRp} applicable={isBonusRpCompLevel(compLevel)} />
      <span data-testid={`predicted-score-${matchKey}-${side}`} className="numeric-cell text-[var(--color-text-primary)]">
        <Rating size="cell" value={score} sigma={sd} />
      </span>
    </span>
  );
}

export function ActualScoreLine({
  matchKey,
  side,
  score,
  isLoser,
  season,
  actualBonusRp,
  compLevel,
}: {
  matchKey: string;
  side: "red" | "blue";
  score: number;
  isLoser: boolean;
  season: number;
    /** Actual bonus flags, in the season's bonus order. `null` means not derivable; undefined means not published. */
  actualBonusRp: readonly boolean[] | null | undefined;
    /** Gates the dots, since published playoff rows can still carry bonus flags. */
  compLevel: Parameters<typeof isBonusRpCompLevel>[0];
}) {
  const bonusCount = bonusRpForSeason(season).length;
  const bonusStates = bonusStatesFromFlags(actualBonusRp, bonusCount);
  return (
    <span className="flex items-center gap-[var(--spacing-xs)]">
      <BonusRpDots season={season} side={side} kind="actual" matchKey={matchKey} states={bonusStates} applicable={isBonusRpCompLevel(compLevel)} />
            {/* No RP total: the dots, chip and Call column already carry it. */}
      <span data-testid={`actual-${matchKey}-${side}`} className={cn("numeric-cell whitespace-nowrap", isLoser && "text-[var(--loser-ink)]")}>
        {score}
      </span>
    </span>
  );
}

function MatchRow({ match, domain, teamKey, tinted, season, algorithm }: { match: TeamSeasonMatch; domain: AxisDomain; teamKey: string; tinted: boolean; season: number; algorithm: PublishedAlgorithmId }) {
  const played = match.actualWinner !== undefined;
  const teamIsRed = match.redTeams.includes(teamKey);
  const teamIsBlue = match.blueTeams.includes(teamKey);
    // A letter suffixed key (`frc5199B`, offseason second robot) is on neither
    // alliance when the page shows the parent team. Without this it reads "Loss".
  const teamOnRoster = teamIsRed || teamIsBlue;

  const prediction = teamRowPrediction(match);
  const confidence = prediction === undefined ? undefined : prediction.predictedWinner === "red" ? prediction.pRedWin : 1 - prediction.pRedWin;
  const winnerCorrect = played && prediction !== undefined && prediction.predictedWinner === match.actualWinner;

  const redLoses = played && match.actualWinner === "blue";
  const blueLoses = played && match.actualWinner === "red";

  return (
    <TableRow data-testid={`match-row-${match.matchKey}`} className={cn(tinted ? "match-row-tint" : "match-row-untinted")}>
      <TableCell className="px-[var(--spacing-sm)] py-[var(--spacing-xs)] align-top">
        <div className={cn("match-row-grid", "min-w-0")}>
          <Link
            to="/match/$matchKey"
            params={{ matchKey: match.matchKey }}
            search={{ year: season, algorithm }}
            className={cn("text-role-label text-[var(--color-text-primary)] hover:underline", "match-row-grid__label")}
          >
            {matchLabel(match)}
          </Link>
                    {/* The team's own alliance gets a pill. Its number stays neutral ink; the pill colour carries the signal. */}
          <span className={cn("numeric-cell text-role-body whitespace-nowrap text-[var(--color-text-primary)]", "match-row-grid__red")}>
            <span className={cn("match-alliance-nums", teamIsRed && "match-alliance-nums--mine match-alliance-nums--red")}>
              {match.redTeams.map((key) => (
                <TeamLink key={key} teamKey={key} season={season} algorithm={algorithm} className={cn("match-alliance-num hover:underline", key === teamKey && "match-alliance-num--own")} />
              ))}
            </span>
          </span>
          <span className={cn("numeric-cell text-role-body whitespace-nowrap text-[var(--color-text-primary)]", "match-row-grid__blue")}>
            <span className={cn("match-alliance-nums", teamIsBlue && "match-alliance-nums--mine match-alliance-nums--blue")}>
              {match.blueTeams.map((key) => (
                <TeamLink key={key} teamKey={key} season={season} algorithm={algorithm} className={cn("match-alliance-num hover:underline", key === teamKey && "match-alliance-num--own")} />
              ))}
            </span>
          </span>
        </div>
      </TableCell>
            {/* Empty when unplayed or when the team is on neither alliance. */}
      <TableCell data-testid={`result-${match.matchKey}`} className="w-[64px] px-[var(--spacing-sm)] py-[var(--spacing-xs)] align-top">
        <div className="match-row-grid">
          {played && teamOnRoster && (
            <span className="match-row-grid__both">
              {match.actualWinner === "tie" ? (
                <StatusChip tone="muted">Tie</StatusChip>
              ) : (match.actualWinner === "red" && teamIsRed) || (match.actualWinner === "blue" && teamIsBlue) ? (
                <StatusChip tone="positive">Win</StatusChip>
              ) : (
                <StatusChip tone="negative">Loss</StatusChip>
              )}
            </span>
          )}
        </div>
      </TableCell>
      <TableCell data-testid={`actual-${match.matchKey}`} className="px-[var(--spacing-sm)] py-[var(--spacing-xs)] align-top">
        <div className="match-row-grid">
          {played ? (
            <>
              <span className="match-row-grid__red">
                <ActualScoreLine matchKey={match.matchKey} side="red" score={match.actualRedScore!} isLoser={redLoses} season={season} actualBonusRp={match.actualRedBonusRp} compLevel={match.compLevel} />
              </span>
              <span className="match-row-grid__blue">
                <ActualScoreLine matchKey={match.matchKey} side="blue" score={match.actualBlueScore!} isLoser={blueLoses} season={season} actualBonusRp={match.actualBlueBonusRp} compLevel={match.compLevel} />
              </span>
            </>
          ) : (
            <span className="match-row-grid__both text-role-body whitespace-nowrap text-[var(--color-text-primary)]">
              {match.sortTime !== undefined ? formatScheduledTime(match.sortTime) : ""}
            </span>
          )}
        </div>
      </TableCell>
      <TableCell data-testid={`predicted-score-${match.matchKey}`} className={cn("px-[var(--spacing-sm)] py-[var(--spacing-xs)] align-top", "match-table-rule")}>
        {prediction !== undefined && (
          <div className="match-row-grid">
            <span className="match-row-grid__red">
              <PredictedScoreLine matchKey={match.matchKey} side="red" score={prediction.predictedRedScore} variance={match.redMatchBandVariance} season={season} bonusRp={match.redBonusRp} compLevel={match.compLevel} />
            </span>
            <span className="match-row-grid__blue">
              <PredictedScoreLine matchKey={match.matchKey} side="blue" score={prediction.predictedBlueScore} variance={match.blueMatchBandVariance} season={season} bonusRp={match.blueBonusRp} compLevel={match.compLevel} />
            </span>
          </div>
        )}
      </TableCell>
      <TableCell data-testid={`confidence-${match.matchKey}`} className="px-[var(--spacing-sm)] py-[var(--spacing-xs)] align-top">
        <div className="match-row-grid">
          <span className="match-row-grid__both">
            {prediction === undefined || confidence === undefined ? (
              <NoPrediction matchKey={match.matchKey} />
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
                {/* Kept even with no prediction so the row keeps its height. */}
        <div className="relative" style={{ width: PLOT_W, height: MATCH_GEOMETRY.PLOT_H }}>
          {prediction !== undefined && (
            <>
              <AllianceRow
                matchKey={match.matchKey}
                side="red"
                predicted={prediction.predictedRedScore}
                sd={matchBandSd(match.redMatchBandVariance)}
                actual={match.actualRedScore}
                yBand={MATCH_GEOMETRY.Y_RED}
                domain={domain}
                colorVar="var(--alliance-red)"
                softVar="var(--alliance-red-soft)"
              />
              <AllianceRow
                matchKey={match.matchKey}
                side="blue"
                predicted={prediction.predictedBlueScore}
                sd={matchBandSd(match.blueMatchBandVariance)}
                actual={match.actualBlueScore}
                yBand={MATCH_GEOMETRY.Y_BLUE}
                domain={domain}
                colorVar="var(--alliance-blue)"
                softVar="var(--alliance-blue-soft)"
              />
            </>
          )}
        </div>
      </TableCell>
      <TableCell data-testid={`call-${match.matchKey}`} className="text-role-body px-[var(--spacing-sm)] py-[var(--spacing-xs)] align-top text-[var(--color-text-primary)]">
        <div className="match-row-grid">
          <span className="match-row-grid__both">
            <CallBadge played={played} coldStart={match.coldStart === true} winnerCorrect={winnerCorrect} />
          </span>
        </div>
      </TableCell>
    </TableRow>
  );
}

/**
 * Standard deviation from the Match Band variance (roster size times the sum of
 * squared Sigma Scores). Display only, never the win odds. SPR only: do not fall
 * back to `*ScoreVarianceOwn`, which is a different quantity.
 */
export function matchBandSd(matchBandVariance: number | undefined): number | undefined {
  return matchBandVariance === undefined ? undefined : Math.sqrt(Math.max(0, matchBandVariance));
}

/** The Call column badge. A tie counts as a miss. */
export function CallBadge({ played, coldStart, winnerCorrect }: { played: boolean; coldStart: boolean; winnerCorrect: boolean }) {
  if (!played) {
    return (
      <span aria-hidden="true" className="call-badge call-none">
        {"—"}
      </span>
    );
  }
  if (coldStart) {
        // No prior data for any robot, so the match is not scored. Read the published
        // flag; a 0.5 win probability would also catch ordinary toss ups.
    return (
      <span aria-label="Not scored (no prior data)" className="call-badge call-none">
        {"—"}
      </span>
    );
  }
  return winnerCorrect ? (
    <span aria-label="Prediction correct" className="call-badge call-hit">
      {"✓"}
    </span>
  ) : (
    <span aria-label="Prediction incorrect" className="call-badge call-miss">
      {"✗"}
    </span>
  );
}

/** Sets the row slot heights as CSS variables, so CSS does not repeat `MATCH_ROW_GRID`. */
export const MATCH_ROW_GRID_STYLE = {
  "--match-label-h": `${MATCH_ROW_GRID.LABEL_H}px`,
  "--match-line-h": `${MATCH_ROW_GRID.LINE_H}px`,
} as const;

/** The header row is not a row to pick, so it takes no hover tint. */
export const MATCH_HEAD_ROW_CLASS = "hover:bg-transparent";
/** The axis numbers keep their own spacing, so a tick stays centred on its mark. */
export const MATCH_AXIS_HEAD_CLASS = "pl-[var(--spacing-lg)] tracking-normal";

export function MatchTable({ matches, domain, teamKey, season, algorithm }: MatchTableProps) {
  return (
    <Table bare style={{ borderCollapse: "separate", borderSpacing: 0, ...MATCH_ROW_GRID_STYLE }}>
      <TableHeader>
        <TableRow className={MATCH_HEAD_ROW_CLASS}>
          <TableHead>Match</TableHead>
          {/* No column here is sticky. */}
          <TableHead className="w-[64px]">Result</TableHead>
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
        {matches.map((match, index) => (
          <MatchRow key={match.matchKey} match={match} domain={domain} teamKey={teamKey} tinted={index % 2 === 1} season={season} algorithm={algorithm} />
        ))}
      </TableBody>
    </Table>
  );
}
