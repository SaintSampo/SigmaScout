import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { PageHeader } from "@/components/kit/PageHeader";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Rating } from "@/components/kit/Rating";
import { districtDisplayName } from "@/lib/districtNames";
import { formatRatingNumber } from "@/lib/formatRating";
import { metricKeysFor, TOTAL_KEY } from "@/lib/metricKeys";
import { METRIC_GROUPS, withDerivedGroupMetrics } from "@/lib/metricGroups";
import { resolveMetricTier, TIER_BANDS, type Tier } from "@/lib/tiers";
import { cn } from "@/lib/utils";
import type { TeamSeasonArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import type { PublishedAlgorithmId } from "../../../../../packages/harness/publishedAlgorithms.js";
import { SIGMA_METRIC_KEY } from "../../../../../packages/harness/sigmaScore.js";
import { USA_COUNTRY_VALUE } from "../../../../../packages/harness/teamRanks.js";

type Metrics = TeamSeasonArtifact["metricHistory"][number]["metrics"];
type RankEntry = NonNullable<TeamSeasonArtifact["ranks"]>[number];

export interface TeamHeaderProps {
  artifact: TeamSeasonArtifact;
  algorithmId: PublishedAlgorithmId;
  season: number;
  teamNumber: number;
  /** The team's metrics after its last official match. Absent means the numbers shown are season-final, and the label says so. */
  officialMetrics?: Metrics;
  tabs: ReactNode;
}

/** "Top 5%" for Legendary, "Top 25%" for Epic, "Top 50%" for Rare. Common gets no words. */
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

/**
 * The Teams list filtered to the pool a rank was counted in. A state pool is
 * gated on country too, so a state link carries both or it would land on a
 * larger pool than the number describes.
 */
function rankSearch(entry: RankEntry, season: number, algorithmId: PublishedAlgorithmId) {
  const base = { year: season, algorithm: algorithmId, sortDir: "desc" as const };
  if (entry.scope === "country") return { ...base, country: entry.value };
  if (entry.scope === "district") return { ...base, district: entry.value };
  if (entry.scope === "state") return { ...base, country: USA_COUNTRY_VALUE, state: entry.value };
  return base;
}

/**
 * The top of a team page: who the team is, its record, where it ranks, and
 * one big rating with its three parts beside it.
 *
 * The rating and its parts are read after the team's last official match when
 * the route could find one, so they match the Teams list. The ± is the
 * season's Sigma: a single match row carries no tiered Sigma of its own.
 */
export function TeamHeader({ artifact, algorithmId, season, teamNumber, officialMetrics, tabs }: TeamHeaderProps) {
  const { record, metrics: seasonMetrics } = artifact.seasonStats;
  const shown = officialMetrics ?? seasonMetrics;
  const metrics = withDerivedGroupMetrics(shown, season);
  const total = metrics[TOTAL_KEY];
  const totalTier = resolveMetricTier(total, TOTAL_KEY, artifact.tierCuts);
  const totalWords = tierWords(totalTier);
  // An algorithm that publishes only a total (OPR) has no parts to show.
  const parts =
    metricKeysFor(algorithmId, season).length > 1
      ? METRIC_GROUPS.map((group) => {
          const metric = metrics[group.metricKey];
          // A part summed in the browser from rounded pieces is not the value
          // the publisher ranked, so it never takes a tier from the cut points.
          const cuts = shown[group.metricKey] !== undefined ? artifact.tierCuts : undefined;
          return { key: group.id, label: group.label, metric, tier: resolveMetricTier(metric, group.metricKey, cuts) };
        })
      : [];

  return (
    <PageHeader
      title={artifact.nickname === "" ? `Team ${teamNumber}` : `${teamNumber} ${artifact.nickname}`}
      tabs={tabs}
      lead={
        // Only when a photo is published. If it fails to load, the plain tile stands in.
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
            <span data-testid="team-record">{recordWords(record)}</span>
            {" · official events · "}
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
                <span data-testid="team-rating-basis" className="text-role-label text-[var(--color-text-muted)]">
                  {officialMetrics !== undefined ? "Rating after last official match" : "Rating at end of season"}
                </span>
                <Rating size="hero" value={total.value} sigma={seasonMetrics[SIGMA_METRIC_KEY]?.value} />
              </div>
              {totalWords !== undefined && (
                <span className={cn("mb-1 rounded-md px-2.5 py-1 text-[13px] font-semibold", `metric-tier--${totalTier}`)}>{totalWords}</span>
              )}
            </div>
            {parts.length > 0 && (
              <div data-testid="team-rating-parts" className="grid w-full grid-cols-3 gap-[var(--spacing-sm)] md:w-auto md:grid-cols-[repeat(3,92px)]">
                {parts.map((part) => (
                  <div key={part.key} title={tierWords(part.tier)} className={cn("rounded-lg px-2.5 py-2", part.tier === undefined ? "bg-[var(--color-bg-inset)]" : `metric-tier--${part.tier}`)}>
                    <div className="text-[12px]">{part.label}</div>
                    <div className="text-[18px] font-semibold tabular-nums">{part.metric === undefined ? "" : formatRatingNumber(part.metric.value)}</div>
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
