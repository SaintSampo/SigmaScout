import { cn } from "@/lib/utils";
import { BonusRpDots } from "./BonusRpDots.js";
import { Link } from "@tanstack/react-router";
import { teamNumberFromKey } from "../../../../../packages/client/teamKey.js";
import type { PublishedAlgorithmId } from "../../../../../packages/harness/publishedAlgorithms.js";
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

/** The team number, or the raw key if it is not `frc{number}`. */
export function teamNumberLabel(teamKey: string): string {
  try {
    return `${teamNumberFromKey(teamKey)}`;
  } catch {
    return teamKey;
  }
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
  return <span className={cn("alliance-chip", side === "red" ? "alliance-chip--red" : "alliance-chip--blue")}>{side === "red" ? "Red" : "Blue"}</span>;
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
      <span data-testid={`predicted-score-${matchKey}-${side}`} className="numeric-cell whitespace-nowrap text-[var(--color-text-primary)]">
        {Math.round(score)}
        {sd !== undefined && <span className="text-role-spread-suffix text-[var(--color-text-muted)]">{` ± ${Math.round(sd)}`}</span>}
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
    <tr data-testid={`match-row-${match.matchKey}`} className={cn(tinted ? "match-row-tint" : "match-row-untinted")}>
      <td className="px-[var(--spacing-sm)] py-[var(--spacing-xs)] align-top">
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
                <Link
                  key={key}
                  to="/team/$teamNumber"
                  params={{ teamNumber: teamNumberLabel(key) }}
                  search={{ year: season, algorithm, tab: "overview" }}
                  className={cn("match-alliance-num hover:underline", key === teamKey && "match-alliance-num--own")}
                >
                  {teamNumberLabel(key)}
                </Link>
              ))}
            </span>
          </span>
          <span className={cn("numeric-cell text-role-body whitespace-nowrap text-[var(--color-text-primary)]", "match-row-grid__blue")}>
            <span className={cn("match-alliance-nums", teamIsBlue && "match-alliance-nums--mine match-alliance-nums--blue")}>
              {match.blueTeams.map((key) => (
                <Link
                  key={key}
                  to="/team/$teamNumber"
                  params={{ teamNumber: teamNumberLabel(key) }}
                  search={{ year: season, algorithm, tab: "overview" }}
                  className={cn("match-alliance-num hover:underline", key === teamKey && "match-alliance-num--own")}
                >
                  {teamNumberLabel(key)}
                </Link>
              ))}
            </span>
          </span>
        </div>
      </td>
            {/* Empty when unplayed or when the team is on neither alliance. */}
      <td data-testid={`result-${match.matchKey}`} className="w-[64px] px-[var(--spacing-sm)] py-[var(--spacing-xs)] align-top">
        <div className="match-row-grid">
          {played && teamOnRoster && (
            <span className="match-row-grid__both">
              {match.actualWinner === "tie" ? (
                <span className="result-chip result-chip--tie">Tie</span>
              ) : (match.actualWinner === "red" && teamIsRed) || (match.actualWinner === "blue" && teamIsBlue) ? (
                <span className="result-chip result-chip--win">Win</span>
              ) : (
                <span className="result-chip result-chip--loss">Loss</span>
              )}
            </span>
          )}
        </div>
      </td>
      <td data-testid={`actual-${match.matchKey}`} className="px-[var(--spacing-sm)] py-[var(--spacing-xs)] align-top">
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
      </td>
      <td data-testid={`predicted-score-${match.matchKey}`} className={cn("px-[var(--spacing-sm)] py-[var(--spacing-xs)] align-top", "match-table-rule")}>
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
      </td>
      <td data-testid={`confidence-${match.matchKey}`} className="px-[var(--spacing-sm)] py-[var(--spacing-xs)] align-top">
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
      </td>
      <td className="px-[var(--spacing-sm)] py-[var(--spacing-xs)] pl-[var(--spacing-lg)] align-top">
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
      </td>
      <td data-testid={`call-${match.matchKey}`} className="text-role-body px-[var(--spacing-sm)] py-[var(--spacing-xs)] align-top text-[var(--color-text-primary)]">
        <div className="match-row-grid">
          <span className="match-row-grid__both">
            <CallBadge played={played} coldStart={match.coldStart === true} winnerCorrect={winnerCorrect} />
          </span>
        </div>
      </td>
    </tr>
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

export function MatchTable({ matches, domain, teamKey, season, algorithm }: MatchTableProps) {
  return (
    <table style={{ width: "100%", borderCollapse: "separate", borderSpacing: 0, ...MATCH_ROW_GRID_STYLE }}>
      <thead>
        <tr>
          <th className="p-[var(--spacing-sm)] text-left">
            <span className="text-role-label text-[var(--color-text-muted)]">Match</span>
          </th>
                    {/* No column here is sticky. */}
          <th className="w-[64px] p-[var(--spacing-sm)] text-left">
            <span className="text-role-label text-[var(--color-text-muted)]">Result</span>
          </th>
          <th className="text-role-label p-[var(--spacing-sm)] text-left text-[var(--color-text-muted)]">Actual</th>
          <th className="match-table-rule text-role-label p-[var(--spacing-sm)] text-left text-[var(--color-text-muted)]">Prediction</th>
          <th className="text-role-label p-[var(--spacing-sm)] text-left text-[var(--color-text-muted)]">Confidence</th>
          <th className="p-[var(--spacing-sm)] pl-[var(--spacing-lg)] text-left">
            <AxisHeader domain={domain} />
          </th>
          <th className="text-role-label p-[var(--spacing-sm)] text-left text-[var(--color-text-muted)]">Call</th>
        </tr>
      </thead>
      <tbody>
        {matches.map((match, index) => (
          <MatchRow key={match.matchKey} match={match} domain={domain} teamKey={teamKey} tinted={index % 2 === 1} season={season} algorithm={algorithm} />
        ))}
      </tbody>
    </table>
  );
}
