import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { PageHeader } from "@/components/kit/PageHeader";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { ExplainLink } from "../methodology/ExplainLink.js";
import { Rating } from "@/components/kit/Rating";
import { districtDisplayName } from "@/lib/districtNames";
import { formatRatingNumber } from "@/lib/formatRating";
import { metricKeysFor, TOTAL_KEY } from "@/lib/metricKeys";
import { METRIC_GROUPS, withDerivedGroupMetrics } from "@/lib/metricGroups";
import { isRosterOnlySeason, rosterRatingBasis } from "@/lib/seasonGame";
import { resolveMetricTier, TIER_BANDS, type Tier } from "@/lib/tiers";
import { cn } from "@/lib/utils";
import type { TeamSeasonArtifact } from "../../../../../packages/wire/pageArtifacts.js";
import type { PublishedAlgorithmId } from "../../../../../packages/wire/publishedAlgorithms.js";
import { SIGMA_METRIC_KEY } from "../../../../../packages/wire/sigmaScore.js";
import { USA_COUNTRY_VALUE } from "../../../../../packages/wire/teamRanks.js";

type Metrics = TeamSeasonArtifact["metricHistory"][number]["metrics"];
type RankEntry = NonNullable<TeamSeasonArtifact["ranks"]>[number];

export interface TeamHeaderProps {
  artifact: TeamSeasonArtifact;
  algorithmId: PublishedAlgorithmId;
  season: number;
  teamNumber: number;
    /** Metrics after the last official match. Absent means season final numbers are shown. */
  officialMetrics?: Metrics;
  /** Omitted on a page with no tabs. */
  tabs?: ReactNode;
}

function tierWords(tier: Tier | undefined): string | undefined {
  if (tier === undefined || tier === "common") return undefined;
  const band = TIER_BANDS.find((entry) => entry.tier === tier);
  return band === undefined ? undefined : `Top ${100 - band.min}%`;
}

function recordWords({ wins, losses, ties }: { wins: number; losses: number; ties: number }): string {
  const parts = [`${wins} ${wins === 1 ? "win" : "wins"}`, `${losses} ${losses === 1 ? "loss" : "losses"}`];
  if (ties > 0) parts.push(`${ties} ${ties === 1 ? "tie" : "ties"}`);
  const played = wins + losses + ties;
  // A rate over zero matches is undefined, never a coerced zero.
  return played === 0 ? parts.join(", ") : `${parts.join(", ")} · ${Math.round((wins / played) * 100)}%`;
}

function rankLabel(entry: RankEntry): string {
  if (entry.scope === "world") return "World";
  if (entry.scope === "district") return entry.value !== undefined ? districtDisplayName(entry.value) : "District";
  return entry.value ?? "";
}

/** The Teams list filtered to the rank's pool. A state pool also needs the country, or the link lands on a bigger pool. */
function rankSearch(entry: RankEntry, season: number, algorithmId: PublishedAlgorithmId) {
  const base = { year: season, algorithm: algorithmId, sortDir: "desc" as const };
  if (entry.scope === "country") return { ...base, country: entry.value };
  if (entry.scope === "district") return { ...base, district: entry.value };
  if (entry.scope === "state") return { ...base, country: USA_COUNTRY_VALUE, state: entry.value };
  return base;
}

/**
 * Team page header. Ratings are as of the last official match when known, to
 * match the Teams list. The ± is the season's Sigma, since a match row has no
 * tiered Sigma.
 *
 * A roster-only season has no matches, so there is no record. Its rating is an
 * earlier season's and the label names that season.
 */
export function TeamHeader({ artifact, algorithmId, season, teamNumber, officialMetrics, tabs }: TeamHeaderProps) {
  const { record, metrics: seasonMetrics } = artifact.seasonStats;
  const shown = officialMetrics ?? seasonMetrics;
  const metrics = withDerivedGroupMetrics(shown, season);
  const total = metrics[TOTAL_KEY];
  const rosterOnly = isRosterOnlySeason(season);
  const totalTier = resolveMetricTier(total, TOTAL_KEY, artifact.tierCuts);
  const totalWords = tierWords(totalTier);
    // OPR publishes only a total, so it has no parts.
  const parts =
    metricKeysFor(algorithmId, season).length > 1
      ? METRIC_GROUPS.map((group) => {
          const metric = metrics[group.metricKey];
                    // A part summed in the browser is not what the publisher ranked, so it gets no tier.
          const cuts = shown[group.metricKey] !== undefined ? artifact.tierCuts : undefined;
          return { key: group.id, label: group.label, metric, tier: resolveMetricTier(metric, group.metricKey, cuts) };
        })
      : [];

  return (
    <PageHeader
      title={artifact.nickname === "" ? `Team ${teamNumber}` : `${teamNumber} ${artifact.nickname}`}
      tabs={tabs}
      lead={
                // A photo that fails to load shows the plain tile.
        artifact.robotImageUrl !== undefined && (
          <Avatar className="size-16 rounded-lg after:rounded-lg md:size-24">
            <AvatarImage src={artifact.robotImageUrl} alt={`Team ${teamNumber} robot`} className="rounded-lg" />
            <AvatarFallback className="rounded-lg bg-[var(--color-bg-inset)]" />
          </Avatar>
        )
      }
      meta={
        <div className="flex flex-col gap-[var(--spacing-xs)]">
          <div>
            {!rosterOnly && (
              <>
                <span data-testid="team-record">{recordWords(record)}</span>
                {" · official events · "}
              </>
            )}
            <a href={`https://www.thebluealliance.com/team/${teamNumber}`} target="_blank" rel="noopener" className="text-[var(--color-accent)] hover:underline">
              The Blue Alliance
            </a>
          </div>
          {artifact.ranks !== undefined && artifact.ranks.length > 0 && (
            <div data-testid="team-ranks" className="flex flex-wrap gap-x-[var(--spacing-md)]">
              {artifact.ranks.map((entry) => (
                <Link key={entry.scope} to="/teams" search={rankSearch(entry, season, algorithmId)} className="hover:underline">
                  <span className="font-semibold text-[var(--color-text-primary)]">#{entry.rank}</span> of {entry.total.toLocaleString()} · {rankLabel(entry)}
                </Link>
              ))}
            </div>
          )}
        </div>
      }
      aside={
        total !== undefined && (
          <>
            <div className="flex items-end gap-[var(--spacing-sm)]">
              <div className="flex flex-col gap-0.5">
                <span className="text-role-label text-[var(--color-text-muted)]">
                  <span data-testid="team-rating-basis">
                    {artifact.ratingsSeason !== undefined
                      ? rosterRatingBasis(artifact.ratingsSeason)
                      : officialMetrics !== undefined
                        ? "Rating after last official match"
                        : "Rating at end of season"}
                  </span>
                  {artifact.ratingsSeason === undefined && officialMetrics !== undefined && (
                    <>
                      {" "}
                      <ExplainLink card="official-rating">What this means</ExplainLink>
                    </>
                  )}
                </span>
                <Rating size="hero" value={total.value} sigma={seasonMetrics[SIGMA_METRIC_KEY]?.value} />
              </div>
              {totalWords !== undefined && (
                <span className={cn("text-role-small mb-1 rounded-md px-2.5 py-1 font-semibold", `metric-tier--${totalTier}`)}>{totalWords}</span>
              )}
            </div>
            {parts.length > 0 && (
              <div data-testid="team-rating-parts" className="grid w-full grid-cols-3 gap-[var(--spacing-sm)] md:w-auto md:grid-cols-[repeat(3,92px)]">
                {parts.map((part) => (
                  <div key={part.key} title={tierWords(part.tier)} className={cn("rounded-lg px-2.5 py-2", part.tier === undefined ? "bg-[var(--color-bg-inset)]" : `metric-tier--${part.tier}`)}>
                    <div className="text-role-caption">{part.label}</div>
                    <div className="text-[length:var(--type-subhead)] font-semibold tabular-nums">{part.metric === undefined ? "" : formatRatingNumber(part.metric.value)}</div>
                  </div>
                ))}
              </div>
            )}
          </>
        )
      }
    />
  );
}
