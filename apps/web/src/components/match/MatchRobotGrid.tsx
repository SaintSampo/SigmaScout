import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Skeleton } from "@/components/ui/skeleton";
import { MetricValue } from "@/components/MetricValue";
import { TotalSigmaValue, totalColumnHeader } from "@/components/TotalSigmaValue";
import { cn } from "@/lib/utils";
import { Surface } from "@/components/kit/Surface";
import { TeamLink, teamLabel, teamNickname } from "@/components/team/TeamLink";
import { useIsMobile } from "@/lib/breakpoints";
import { formatRating, formatRatingNumber } from "@/lib/formatRating";
import { METRIC_GROUPS } from "../../lib/metricGroups.js";
import { TOTAL_KEY } from "../../lib/metricKeys.js";
import { metricDisplayLabel } from "../../lib/metricLabels.js";
import { resolveMetricTier } from "../../lib/tiers.js";
import type { PreMatchBasis, PreMatchMetrics } from "../../lib/preMatchMetrics.js";
import type { SeasonTierCuts, TeamSeasonArtifact } from "../../../../../packages/wire/pageArtifacts.js";
import type { PublishedAlgorithmId } from "../../../../../packages/wire/publishedAlgorithms.js";
import { SIGMA_METRIC_KEY } from "../../../../../packages/wire/sigmaScore.js";

/** The match page's six robot grid. No fetching: the route builds `byTeamKey`. */
export interface MatchRobotRecord {
  artifact?: TeamSeasonArtifact;
  preMatch?: PreMatchMetrics;
  isPending: boolean;
}

export interface MatchRobotGridProps {
  redTeams: readonly string[];
  blueTeams: readonly string[];
  byTeamKey: Readonly<Record<string, MatchRobotRecord>>;
  season: number;
  algorithm: PublishedAlgorithmId;
  /** Tier cuts from the event artifact, so a value with no percentile still gets a tier. */
  tierCuts?: SeasonTierCuts;
}

/** Shown once when all six cards share one as-of basis. */
const COMBINED_BASIS_NOTE: Readonly<Record<PreMatchBasis, string>> = {
  "before-this-match": "These are each team's ratings going into this match.",
  "latest-played": "This match has not been played yet; these are each team's ratings as of its most recent played match.",
};

/** Shown per card only when the cards disagree. */
const PER_CARD_BASIS_NOTE: Readonly<Record<PreMatchBasis, string>> = {
  "before-this-match": "As of immediately before this match",
  "latest-played": "As of its most recent played match",
};

const NO_PRE_MATCH_METRICS_NOTE = "No pre-match metrics for this team.";

/** A second robot with no name reads "Second robot", as it does on a phone. */
function robotNickname(teamKey: string, artifact: MatchRobotRecord["artifact"], numberLabel: string): string {
  return teamNickname(teamKey, artifact?.nickname) || `Team ${numberLabel}`;
}

interface MetricCellSpec {
  key: string;
  label: string;
}

const METRIC_CELLS: readonly MetricCellSpec[] = [
  ...METRIC_GROUPS.map((group) => ({ key: group.metricKey, label: group.label })),
  { key: TOTAL_KEY, label: metricDisplayLabel(TOTAL_KEY) },
];

/**
 * The four metric cells. Total is shown with the Sigma Score; both come from
 * one `metricHistory` row so they share an as-of instant. Never substitute a
 * season final value, which would read as a pre-match number. The Sigma half
 * appears only when the row has `SIGMA_METRIC_KEY`, and has no tier because a
 * per match value has no percentile.
 */
function RobotMetricCells({
  preMatch,
  isPending,
  algorithm,
  tierCuts,
}: {
  preMatch: PreMatchMetrics | undefined;
  isPending: boolean;
  algorithm: PublishedAlgorithmId;
  tierCuts: SeasonTierCuts | undefined;
}) {
  if (isPending) {
    return (
      <div className="flex flex-wrap gap-x-[var(--spacing-lg)] gap-y-[var(--spacing-xs)]">
        {METRIC_CELLS.map((cell) => (
          <div key={cell.key} className="flex min-w-0 flex-col items-start gap-[var(--spacing-xs)]">
            <span className="text-role-label text-[var(--color-text-muted)]">{cell.label}</span>
            <Skeleton className="h-5 w-12" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap gap-x-[var(--spacing-lg)] gap-y-[var(--spacing-xs)]">
      {METRIC_CELLS.map((cell) => {
        const entry = preMatch?.metrics[cell.key];
        const isTotal = cell.key === TOTAL_KEY;
        const sigmaEntry = isTotal ? preMatch?.metrics[SIGMA_METRIC_KEY] : undefined;
        return (
          <div key={cell.key} className="flex min-w-0 flex-col items-start gap-[var(--spacing-xs)]">
            <span className="text-role-label text-[var(--color-text-muted)]">
              {sigmaEntry === undefined ? cell.label : totalColumnHeader(algorithm)}
            </span>
            {isTotal ? (
              <TotalSigmaValue whole
                total={entry}
                totalTier={resolveMetricTier(entry, cell.key, tierCuts)}
                sigma={sigmaEntry === undefined ? undefined : { value: sigmaEntry.value }}
              />
            ) : (
              <MetricValue whole metric={entry} tier={resolveMetricTier(entry, cell.key, tierCuts)} />
            )}
          </div>
        );
      })}
      {preMatch === undefined && <p className="text-role-label text-[var(--color-text-muted)] basis-full">{NO_PRE_MATCH_METRICS_NOTE}</p>}
    </div>
  );
}

function RobotCard({
  teamKey,
  side,
  record,
  season,
  algorithm,
  showPerCardBasisNote,
  tierCuts,
}: {
  teamKey: string;
  side: "red" | "blue";
  record: MatchRobotRecord;
  season: number;
  algorithm: PublishedAlgorithmId;
  showPerCardBasisNote: boolean;
  tierCuts: SeasonTierCuts | undefined;
}) {
  const numberLabel = teamLabel(teamKey);
  const nickname = robotNickname(teamKey, record.artifact, numberLabel);

  return (
    <Surface data-testid={`robot-card-${teamKey}`} className="flex min-w-0 flex-col gap-[var(--spacing-sm)] p-[var(--spacing-md)]">
      <div className="flex min-w-0 items-center gap-[var(--spacing-sm)]">
        {/* Radix swaps to `AvatarFallback` if the image fails to load. */}
        <Avatar className="size-16 shrink-0 rounded-[var(--radius)] after:rounded-[var(--radius)]">
          {record.artifact?.robotImageUrl !== undefined && (
            <AvatarImage src={record.artifact.robotImageUrl} alt={`${nickname} robot photo`} className="rounded-[var(--radius)]" />
          )}
          <AvatarFallback
            role="img"
            aria-label={`No robot photo available for team ${numberLabel}`}
            className="rounded-[var(--radius)] bg-[var(--color-bg-surface)]"
          />
        </Avatar>
        <div className="flex min-w-0 flex-col">
          <TeamLink teamKey={teamKey} season={season} algorithm={algorithm} className={cn("numeric-cell text-role-body hover:underline", side === "red" ? "text-[var(--alliance-red)]" : "text-[var(--alliance-blue)]")} />
          <span title={nickname} className="text-role-label min-w-0 truncate text-[var(--color-text-muted)]">
            {nickname}
          </span>
        </div>
      </div>
      {showPerCardBasisNote && record.preMatch !== undefined && (
        <span className="text-role-label text-[var(--color-text-muted)]">{PER_CARD_BASIS_NOTE[record.preMatch.basis]}</span>
      )}
      <RobotMetricCells preMatch={record.preMatch} isPending={record.isPending} algorithm={algorithm} tierCuts={tierCuts} />
    </Surface>
  );
}

/**
 * One robot as a phone row: who it is, its rating, and the parts under the
 * name. The whole row opens the team.
 */
function RobotRow({ teamKey, record, season, algorithm, showPerCardBasisNote, tierCuts }: { teamKey: string; record: MatchRobotRecord; season: number; algorithm: PublishedAlgorithmId; showPerCardBasisNote: boolean; tierCuts: SeasonTierCuts | undefined }) {
  const numberLabel = teamLabel(teamKey);
  const metrics = record.preMatch?.metrics;
  const total = metrics?.[TOTAL_KEY];
  const parts = METRIC_GROUPS.filter((group) => metrics?.[group.metricKey] !== undefined).map((group) => `${group.label} ${formatRatingNumber(metrics![group.metricKey]!.value)}`);
  return (
    <TeamLink
      teamKey={teamKey}
      season={season}
      algorithm={algorithm}
      className="grid min-h-[64px] grid-cols-[44px_minmax(0,1fr)_auto] content-center items-center gap-x-[var(--spacing-sm)] gap-y-0.5 border-t border-[var(--color-border)] px-[var(--spacing-md)] py-[var(--spacing-sm)]"
    >
      <Avatar data-testid={`robot-card-${teamKey}`} className="row-span-2 size-11 rounded-[var(--radius)] after:rounded-[var(--radius)]">
        {record.artifact?.robotImageUrl !== undefined && <AvatarImage src={record.artifact.robotImageUrl} alt="" className="rounded-[var(--radius)]" />}
        <AvatarFallback className="rounded-[var(--radius)] bg-[var(--color-bg-inset)]" />
      </Avatar>
      <span className="truncate">
        <span className="font-semibold tabular-nums">{numberLabel}</span> <span className="text-[var(--color-text-muted)]">{teamNickname(teamKey, record.artifact?.nickname)}</span>
      </span>
      {record.isPending ? (
        <Skeleton className="h-6 w-16" />
      ) : total !== undefined ? (
        <span className={`metric-tier metric-tier--${resolveMetricTier(total, TOTAL_KEY, tierCuts) ?? "common"} min-w-0! font-semibold whitespace-nowrap`}>{formatRating(total.value, metrics?.[SIGMA_METRIC_KEY]?.value)}</span>
      ) : (
        <span />
      )}
      {/* Under the name and the rating, so the three parts get the full width. */}
      <span className="text-role-small col-span-2 col-start-2 text-[var(--color-text-muted)] tabular-nums">
          {record.isPending ? "\u00a0" : record.preMatch === undefined ? "No rating before this match" : parts.join(" · ")}
          {showPerCardBasisNote && record.preMatch !== undefined && ` · ${PER_CARD_BASIS_NOTE[record.preMatch.basis]}`}
      </span>
    </TeamLink>
  );
}

export function MatchRobotGrid({ redTeams, blueTeams, byTeamKey, season, algorithm, tierCuts }: MatchRobotGridProps) {
  const allKeys = [...redTeams, ...blueTeams];
  const resolvedBases = allKeys
    .map((key) => byTeamKey[key]?.preMatch)
    .filter((preMatch): preMatch is PreMatchMetrics => preMatch !== undefined)
    .map((preMatch) => preMatch.basis);
  const uniqueBases = new Set(resolvedBases);
  // One shared note when all cards agree; otherwise each card states its own.
  const combinedBasis = uniqueBases.size === 1 ? [...uniqueBases][0] : undefined;
  const basesDisagree = uniqueBases.size > 1;
  const isMobile = useIsMobile();

  if (isMobile) {
    return (
      <div className="flex flex-col gap-[var(--spacing-md)]">
        {([["red", "Red alliance", redTeams], ["blue", "Blue alliance", blueTeams]] as const).map(([side, title, teams]) => (
          <Surface key={side} className="overflow-hidden">
            <h2 className="text-role-body flex items-center gap-[var(--spacing-sm)] bg-[var(--color-bg-inset)] px-[var(--spacing-md)] py-[var(--spacing-sm)] font-semibold">
              <span aria-hidden="true" className="size-2.5 rounded-sm" style={{ background: `var(--alliance-${side})` }} />
              {title}
            </h2>
            {teams.map((teamKey) => (
              <RobotRow key={teamKey} teamKey={teamKey} record={byTeamKey[teamKey] ?? { isPending: false }} season={season} algorithm={algorithm} showPerCardBasisNote={basesDisagree} tierCuts={tierCuts} />
            ))}
          </Surface>
        ))}
        {combinedBasis !== undefined && (
          <p data-testid="match-robot-grid-as-of" className="text-role-label text-[var(--color-text-muted)]">
            {COMBINED_BASIS_NOTE[combinedBasis]}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-[var(--spacing-md)]">
      {combinedBasis !== undefined && (
        <p data-testid="match-robot-grid-as-of" className="text-role-label text-[var(--color-text-muted)]">
          {COMBINED_BASIS_NOTE[combinedBasis]}
        </p>
      )}
      <div className="grid grid-cols-1 gap-[var(--spacing-sm)] sm:grid-cols-2 lg:grid-cols-3">
        {redTeams.map((teamKey) => (
          <RobotCard
            key={teamKey}
            teamKey={teamKey}
            side="red"
            record={byTeamKey[teamKey] ?? { isPending: false }}
            season={season}
            algorithm={algorithm}
            showPerCardBasisNote={basesDisagree}
            tierCuts={tierCuts}
          />
        ))}
        {blueTeams.map((teamKey) => (
          <RobotCard
            key={teamKey}
            teamKey={teamKey}
            side="blue"
            record={byTeamKey[teamKey] ?? { isPending: false }}
            season={season}
            algorithm={algorithm}
            showPerCardBasisNote={basesDisagree}
            tierCuts={tierCuts}
          />
        ))}
      </div>
    </div>
  );
}
