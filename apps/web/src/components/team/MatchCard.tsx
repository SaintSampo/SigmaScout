import { bonusRpForSeason, bonusStatesFromFlags } from "../../lib/bonusRp.js";
import { isBonusRpCompLevel } from "../../../../../packages/core/rankingPoints/constants.js";
import { BonusRpDots } from "./BonusRpDots.js";
import { Link } from "@tanstack/react-router";
import { StatusChip } from "@/components/kit/StatusChip";
import { cn } from "@/lib/utils";
import { matchConfidencePercent } from "../../lib/predictionPercent.js";
import type { PublishedAlgorithmId } from "../../../../../packages/harness/publishedAlgorithms.js";
import { CallBadge, formatScheduledTime, matchBandSd, matchLabel, teamNumberLabel } from "./MatchTable.js";
import { scaleToPlot, teamRowPrediction, type AxisDomain, type TeamSeasonMatch } from "./matchAxis.js";

type Side = "red" | "blue";

/** What a card reads. A team page row and an event page row both fit it. */
export type MatchCardMatch = Pick<TeamSeasonMatch, "matchKey" | "compLevel" | "setNumber" | "matchNumber"> &
  Parameters<typeof teamRowPrediction>[0] & {
    redTeams: readonly string[];
    blueTeams: readonly string[];
    redMatchBandVariance?: number;
    blueMatchBandVariance?: number;
    sortTime?: number;
    actualWinner?: "red" | "blue" | "tie";
    actualRedScore?: number;
    actualBlueScore?: number;
    coldStart?: boolean;
    redBonusRp?: readonly number[];
    blueBonusRp?: readonly number[];
    actualRedBonusRp?: readonly boolean[] | null;
    actualBlueBonusRp?: readonly boolean[] | null;
  };

/** The one line that explains the strip, shown once per list of cards. */
export function StripCaption({ hasBands }: { hasBands: boolean }) {
  return (
    <p className="text-role-label text-[var(--color-text-muted)]">
      {hasBands && "The soft bar is where we expected the score to land. "}The line is our best guess. The ring is what happened.
    </p>
  );
}

const SIDE_INK: Record<Side, string> = { red: "var(--alliance-red)", blue: "var(--alliance-blue)" };
const SIDE_SOFT: Record<Side, string> = { red: "var(--alliance-red-soft)", blue: "var(--alliance-blue-soft)" };

/** A score's place on the shared axis, as a percent of the strip's width. */
function at(value: number, domain: AxisDomain): string {
  return `${Math.max(0, Math.min(100, scaleToPlot(value, domain, 100)))}%`;
}

/** One alliance on the strip: soft bar for the expected range, line for the best guess, ring for the real score. */
function StripMarks({ side, top, predicted, sd, actual, domain }: { side: Side; top: number; predicted: number; sd: number | undefined; actual: number | undefined; domain: AxisDomain }) {
  const low = sd === undefined ? 0 : scaleToPlot(predicted - sd, domain, 100);
  const high = sd === undefined ? 0 : scaleToPlot(predicted + sd, domain, 100);
  return (
    <>
      {sd !== undefined && <div className="absolute h-2 rounded" style={{ top: top + 3, left: `${Math.max(0, low)}%`, width: `${Math.min(100, high) - Math.max(0, low)}%`, background: SIDE_SOFT[side] }} />}
      <div className="absolute h-3.5 w-0.5 -translate-x-1/2" style={{ top, left: at(predicted, domain), background: SIDE_INK[side] }} />
      {actual !== undefined && <div className="absolute size-3 -translate-x-1/2 rounded-full bg-white" style={{ top: top + 1, left: at(actual, domain), border: `3px solid ${SIDE_INK[side]}` }} />}
    </>
  );
}

/**
 * One match as a phone card. It holds what the wide table's row holds, minus
 * the bonus point dots, stacked so nothing scrolls sideways. The strip uses
 * the same scale as the table, so cards compare with each other.
 *
 * With a `teamKey` the card is that team's: its number is bold and the card
 * says Won or Lost. Without one, as on an event page, it takes no side.
 */
export function MatchCard({ match, domain, teamKey, season, algorithm }: { match: MatchCardMatch; domain: AxisDomain; teamKey?: string; season: number; algorithm: PublishedAlgorithmId }) {
  const played = match.actualWinner !== undefined;
  const mySide: Side | undefined = teamKey === undefined ? undefined : match.redTeams.includes(teamKey) ? "red" : match.blueTeams.includes(teamKey) ? "blue" : undefined;
  const prediction = teamRowPrediction(match);
  const bonusCount = bonusRpForSeason(season).length;
  const confidence = prediction === undefined ? undefined : prediction.predictedWinner === "red" ? prediction.pRedWin : 1 - prediction.pRedWin;
  const sides = [
    { side: "red" as const, teams: match.redTeams, predicted: prediction?.predictedRedScore, sd: matchBandSd(match.redMatchBandVariance), actual: match.actualRedScore },
    { side: "blue" as const, teams: match.blueTeams, predicted: prediction?.predictedBlueScore, sd: matchBandSd(match.blueMatchBandVariance), actual: match.actualBlueScore },
  ];

  return (
    <li data-testid={`match-card-${match.matchKey}`} className="flex flex-col gap-[var(--spacing-sm)] border-t border-[var(--color-border)] px-[var(--spacing-md)] py-[var(--spacing-sm)]">
      <div className="flex items-center gap-[var(--spacing-sm)]">
        <Link to="/match/$matchKey" params={{ matchKey: match.matchKey }} search={{ year: season, algorithm }} className="tap-target inline-flex items-center font-semibold text-[var(--color-text-primary)] hover:underline">
          {matchLabel(match)}
        </Link>
        {/* A team on neither roster (a second robot's key at an offseason event) gets no result, never a guessed loss. */}
        {played && mySide !== undefined && (
          <StatusChip tone={match.actualWinner === "tie" ? "neutral" : match.actualWinner === mySide ? "positive" : "negative"}>
            {match.actualWinner === "tie" ? "Tie" : match.actualWinner === mySide ? "Won" : "Lost"}
          </StatusChip>
        )}
        {!played && match.sortTime !== undefined && <span className="text-role-label text-[var(--color-text-muted)]">{formatScheduledTime(match.sortTime)}</span>}
        <span className="flex-1" />
        {prediction === undefined || confidence === undefined ? (
          <span className="text-role-label text-[var(--color-text-muted)]">No prediction</span>
        ) : (
          <span className="text-[13px] text-[var(--color-text-muted)]">
            {played ? "We said " : "We say "}
            <span className="font-semibold" style={{ color: SIDE_INK[prediction.predictedWinner] }}>
              {prediction.predictedWinner === "red" ? "Red" : "Blue"} {matchConfidencePercent(confidence)}%
            </span>
          </span>
        )}
        {played && <CallBadge played coldStart={match.coldStart === true} winnerCorrect={prediction !== undefined && prediction.predictedWinner === match.actualWinner} />}
      </div>

      <div className="grid grid-cols-[10px_minmax(0,1fr)_auto_auto] items-center gap-x-[var(--spacing-sm)] gap-y-1">
        {sides.map(({ side, teams, predicted, sd, actual }) => (
          <div key={side} className="contents">
            <span className="size-2.5 rounded-sm" style={{ background: SIDE_INK[side] }} aria-label={side === "red" ? "Red" : "Blue"} role="img" />
            <span className="flex gap-[var(--spacing-sm)] tabular-nums">
              {teams.map((key) => (
                <Link key={key} to="/team/$teamNumber" params={{ teamNumber: teamNumberLabel(key) }} search={{ year: season, algorithm, tab: "overview" }} className={cn("py-1 text-[var(--color-text-primary)] hover:underline", key === teamKey && "font-semibold")}>
                  {teamNumberLabel(key)}
                </Link>
              ))}
            </span>
            <span className="text-[13px] text-[var(--color-text-muted)] tabular-nums">
              {predicted !== undefined && `${played ? "said" : "about"} ${Math.round(predicted)}${sd === undefined ? "" : ` ± ${Math.round(sd)}`}`}
            </span>
            <span className={cn("min-w-8 text-right font-semibold tabular-nums", played && match.actualWinner !== side && match.actualWinner !== "tie" && "text-[var(--loser-ink)]")}>{actual}</span>
          </div>
        ))}
      </div>

      {/* Qualification matches only: playoffs award no bonus ranking points. Earned ones once played, the predicted ones before. */}
      {bonusCount > 0 && isBonusRpCompLevel(match.compLevel) && (
        <div data-testid={`match-card-bonus-${match.matchKey}`} className="flex items-center gap-[var(--spacing-md)] text-[13px] text-[var(--color-text-muted)]">
          <span>{played ? "Bonus points earned" : "Bonus points likely"}</span>
          {(["red", "blue"] as const).map((side) =>
            played ? (
              <BonusRpDots key={side} season={season} side={side} kind="actual" matchKey={match.matchKey} states={bonusStatesFromFlags(side === "red" ? match.actualRedBonusRp : match.actualBlueBonusRp, bonusCount)} applicable />
            ) : (
              <BonusRpDots key={side} season={season} side={side} kind="predicted" matchKey={match.matchKey} probabilities={side === "red" ? match.redBonusRp : match.blueBonusRp} applicable />
            ),
          )}
        </div>
      )}

      {prediction !== undefined && (
        <div aria-hidden="true" className="relative h-[30px] rounded-md bg-[var(--color-bg-page)]">
          {sides.map(({ side, predicted, sd, actual }) => predicted !== undefined && <StripMarks key={side} side={side} top={side === "red" ? 1 : 15} predicted={predicted} sd={sd} actual={actual} domain={domain} />)}
        </div>
      )}
    </li>
  );
}
