/**
 * The Alliances tab: one row per published alliance. It is the one place the site
 * computes a number instead of showing a published one.
 */
import { Surface } from "@/components/kit/Surface";
import { useIsMobile } from "@/lib/breakpoints";
import { columnSizingFeature, createColumnHelper, tableFeatures, useTable } from "@tanstack/react-table";
import { useMemo } from "react";
import { InfoIcon } from "lucide-react";
import type { DisplayMetric } from "@/components/MetricValue";
import { TotalSigmaValue } from "@/components/TotalSigmaValue";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SkeletonRows } from "@/components/Skeletons";
import { algorithmDisplayLabel } from "@/components/ribbon/AlgorithmSelect";
import { TOTAL_KEY } from "@/lib/metricKeys";
import { teamNumberFromKey } from "../../../../../packages/client/teamKey";
import { TeamLink, teamLabel, teamNickname } from "@/components/team/TeamLink";
import { formatRating } from "@/lib/formatRating";
import { resolveMetricTier, tierForPercentile, type Tier } from "@/lib/tiers";
import { estimateCombinedTier } from "@/lib/allianceTierApproximation";
import type { PublishedAlgorithmId } from "../../../../../packages/wire/publishedAlgorithms.js";
import { allianceSigmaBandVariance, sigmaMatchBandVariance, SIGMA_METRIC_KEY, usesSigmaScore } from "../../../../../packages/wire/sigmaScore.js";
import type { EventArtifact, SeasonTierCuts } from "../../../../../packages/wire/pageArtifacts.js";

type EventTeam = EventArtifact["teams"][number];
type EventAlliance = NonNullable<EventArtifact["alliances"]>[number];

/**
 * Only the first three picks are summed, so rows with and without a backup stay
 * comparable.
 */
export const ALLIANCE_COMBINED_PICK_COUNT = 3;

/** A pick's own total. Each pick is tiered by its own published percentile. */
interface AlliancePickTotal extends DisplayMetric {
  percentile?: number;
}

/** A pick's Sigma Score. Absent for OPR and EPA. */
interface AlliancePickSigma {
  value: number;
  percentile?: number;
}

/** One alliance pick as shown. `total` is absent when the artifact has no row for the team. */
export interface AlliancePick {
  teamKey: string;
  teamNumber: number;
  total: AlliancePickTotal | undefined;
  /** Shown as the right half of the total's split pill. */
  sigma: AlliancePickSigma | undefined;
}

/** One alliance's row. */
export interface AllianceRow {
  allianceNumber: number;
  picks: AlliancePick[];
  combined: DisplayMetric | undefined;
  combinable: boolean;
  /** The 3x estimate of a tier for `combined`, never an exact tier. See `@/lib/allianceTierApproximation`. */
  combinedApproxTier: Tier | undefined;
  /**
   * The untiered ± for the combined total: the Match Band formula over the first
   * three picks' Sigma Scores. Absent unless all three have one, since a partial
   * band would understate the miss.
   */
  combinedSigma: number | undefined;
  /** TBA's playoff record. Absent when there is none; never a made up 0-0-0. */
  record: { wins: number; losses: number; ties: number } | undefined;
}

/**
 * Sums the first three picks' totals. Returns `undefined` if any is missing: a
 * partial sum looks just like a full one but is about a third low. Never treat a
 * missing value as 0.
 *
 * The combined ± assumes zero covariance between picks. Real correlation between
 * partners is positive, so the shown figure is a floor.
 */
export function combineAlliancePicks(totals: readonly (DisplayMetric | undefined)[]): DisplayMetric | undefined {
  if (totals.length !== ALLIANCE_COMBINED_PICK_COUNT || totals.some((total) => total === undefined)) {
    return undefined;
  }
  const resolved = totals as DisplayMetric[];
  const value = resolved.reduce((sum, total) => sum + total.value, 0);
  // Value only. The combined ± comes from Sigma Scores in `buildAllianceRows`.
  return { value };
}

/** By alliance number, ties broken by first pick, so the order is total. */
function byAllianceNumberThenFirstPick(a: EventAlliance, b: EventAlliance): number {
  if (a.allianceNumber !== b.allianceNumber) return a.allianceNumber - b.allianceNumber;
  const firstA = a.picks[0] ?? "";
  const firstB = b.picks[0] ?? "";
  return firstA < firstB ? -1 : firstA > firstB ? 1 : 0;
}

/**
 * Looks a pick up in `teams`, then in `allianceTeams` (playoff picks that never
 * took the field here).
 */
function pickFromTeamKey(teamKey: string, teams: readonly EventTeam[], allianceTeams: readonly EventTeam[]): AlliancePick {
  const teamRow = teams.find((candidate) => candidate.teamKey === teamKey) ?? allianceTeams.find((candidate) => candidate.teamKey === teamKey);
  // A second robot's key does not parse; its published number is its parent's.
  const teamNumber = teamRow?.teamNumber ?? teamNumberFromKey(teamKey);
  return {
    teamKey,
    teamNumber,
    total: teamRow?.metrics[TOTAL_KEY],
    sigma: teamRow?.metrics[SIGMA_METRIC_KEY],
  };
}

/** The combined total's ±, only when all three picks have a Sigma Score. */
function combinedSigmaBand(picks: readonly AlliancePick[]): number | undefined {
  const leading = picks.slice(0, ALLIANCE_COMBINED_PICK_COUNT);
  if (leading.length !== ALLIANCE_COMBINED_PICK_COUNT || leading.some((pick) => pick.sigma === undefined)) {
    return undefined;
  }
  const roster = leading.map((pick) => pick.teamKey);
  const byTeam = new Map(leading.map((pick) => [pick.teamKey, (pick.sigma as AlliancePickSigma).value]));
  const variance = sigmaMatchBandVariance(ALLIANCE_COMBINED_PICK_COUNT, allianceSigmaBandVariance(roster, byTeam));
  return variance === undefined ? undefined : Math.sqrt(variance);
}

/**
 * One row per alliance, ordered by alliance number. `picks` is read by position:
 * index 0 is the captain.
 */
export function buildAllianceRows(artifact: EventArtifact, algorithmId: string): AllianceRow[] {
  void algorithmId; // reserved for signature symmetry with the column builder
  const alliances = artifact.alliances ?? [];
  const ordered = [...alliances].sort(byAllianceNumberThenFirstPick);
  const allianceTeams = artifact.allianceTeams ?? [];

  return ordered.map((alliance) => {
    const picks = alliance.picks.map((teamKey) => pickFromTeamKey(teamKey, artifact.teams, allianceTeams));
    const combined = combineAlliancePicks([picks[0]?.total, picks[1]?.total, picks[2]?.total]);
    return {
      allianceNumber: alliance.allianceNumber,
      picks,
      combined,
      combinable: combined !== undefined,
      combinedApproxTier: combined !== undefined ? estimateCombinedTier(combined.value, artifact.tierCuts) : undefined,
      combinedSigma: combined !== undefined ? combinedSigmaBand(picks) : undefined,
      record: alliance.record,
    };
  });
}

/** Whether the artifact has any alliance. Absent and empty read the same. */
export function hasAllianceData(artifact: EventArtifact): boolean {
  return artifact.alliances !== undefined && artifact.alliances.length > 0;
}

/** Shown as the title and label of a tiered Combined Total. */
export const ALLIANCE_APPROX_TIER_DISCLOSURE =
  "Approximate tier: no percentile is published for a 3-team sum, so this is estimated by dividing the combined total by 3 and comparing that to the season's single-team totals.";

/** The notice for alliances with no combined value. */
export function alliancesIncompleteNotice(incomplete: number, total: number, algorithmLabel: string): string {
  const isSingular = incomplete === 1;
  const verb = isSingular ? "is" : "are";
  const possessive = isSingular ? "its" : "their";
  return `${incomplete} of ${total} alliances ${verb} missing a combined value because one of ${possessive} first three picks has no published ${algorithmLabel} total.`;
}

/** "W-L-T", or "" when there is no record. */
export function formatAllianceRecord(record: { wins: number; losses: number; ties: number } | undefined): string {
  if (record === undefined) return "";
  return `${record.wins}-${record.losses}-${record.ties}`;
}

/**
 * Championship division (3) and Einstein (4) alliances have four real members,
 * not three plus a backup. An unknown `eventType` reads as not a Championship.
 */
function isChampionshipEventType(eventType: number | undefined): boolean {
  return eventType === 3 || eventType === 4;
}

/**
 * Column labels. TBA's `picks[1]` is the first pick after the captain. The fourth
 * column's id stays `pickBackup` because e2e tests use it.
 */
function alliancesColumnHeaders(algorithmId: string): readonly [string, string, string, string, string, string, string] {
  return [
    "#",
    "Captain",
    "Pick 1",
    "Pick 2",
    "Pick 3",
    usesSigmaScore(algorithmId) ? "Combined Total ± Sigma" : "Combined Total",
    "Record",
  ];
}

/** Widths measured to fit the widest real pick cell, with and without the Sigma pill. */
export const PICK_COLUMN_WIDTH_SIGMA_PX = 214;
export const PICK_COLUMN_WIDTH_SPREADLESS_PX = 150;

function pickColumnWidth(algorithmId: string): number {
  return usesSigmaScore(algorithmId) ? PICK_COLUMN_WIDTH_SIGMA_PX : PICK_COLUMN_WIDTH_SPREADLESS_PX;
}

/** Widths for Combined Total. The header text is the binding width in most cases. */
export const COMBINED_COLUMN_WIDTH_SIGMA_PX = 180;
export const COMBINED_COLUMN_WIDTH_SPREADLESS_PX = 128;

function combinedColumnWidth(algorithmId: string): number {
  return usesSigmaScore(algorithmId) ? COMBINED_COLUMN_WIDTH_SIGMA_PX : COMBINED_COLUMN_WIDTH_SPREADLESS_PX;
}

/**
 * Width of the fourth pick column. With the "(backup)" label it needs extra room;
 * without it, it matches the other pick columns.
 */
export const BACKUP_COLUMN_WIDTH_SIGMA_PX = 274;
export const BACKUP_COLUMN_WIDTH_PX = 240;

function backupColumnWidth(algorithmId: string, labelled: boolean): number {
  if (!labelled) return pickColumnWidth(algorithmId);
  return usesSigmaScore(algorithmId) ? BACKUP_COLUMN_WIDTH_SIGMA_PX : BACKUP_COLUMN_WIDTH_PX;
}

/** One phone row: the role, the team, its rating. Tall enough to tap. */
const PHONE_ROW_CLASS = "grid min-h-[48px] grid-cols-[56px_minmax(0,1fr)_auto] items-center gap-x-[var(--spacing-sm)] border-t border-[var(--color-border)] px-[var(--spacing-md)] py-[var(--spacing-xs)]";

/** Module level. No column is frozen. */
const features = tableFeatures({ columnSizingFeature });
const columnHelper = createColumnHelper<typeof features, AllianceRow>();

/** One pick: team number and its tiered total, with Sigma in the pill when published. */
function PickCell({
  pick,
  season,
  algorithm,
  tierCuts,
}: {
  pick: AlliancePick | undefined;
  season: number;
  algorithm: PublishedAlgorithmId;
  tierCuts: SeasonTierCuts | undefined;
}) {
  if (pick === undefined) {
    return <span className="numeric-cell"></span>;
  }
  return (
    <TeamLink teamKey={pick.teamKey} season={season} algorithm={algorithm} className="flex items-center gap-[var(--spacing-sm)]">
      <span className="numeric-cell">{teamLabel(pick.teamKey)}</span>
      <TotalSigmaValue whole
        total={pick.total}
        totalTier={resolveMetricTier(pick.total, TOTAL_KEY, tierCuts)}
        // No Sigma cut is published, so Sigma uses its percentile.
        sigma={pick.sigma !== undefined ? { value: pick.sigma.value, tier: tierForPercentile(pick.sigma.percentile) } : undefined}
      />
    </TeamLink>
  );
}

/**
 * Every pick from the fourth on, since the schema sets no maximum. The
 * "(backup)" label is left off at Championships, where the fourth pick is a full
 * member.
 */
function BackupCell({
  picks,
  season,
  algorithm,
  labelled,
  tierCuts,
}: {
  picks: AlliancePick[];
  season: number;
  algorithm: PublishedAlgorithmId;
  labelled: boolean;
  tierCuts: SeasonTierCuts | undefined;
}) {
  if (picks.length === 0) {
    return <span className="numeric-cell"></span>;
  }
  return (
    <span className="flex flex-wrap items-center gap-[var(--spacing-sm)]">
      {picks.map((pick) => (
        <TeamLink key={pick.teamKey} teamKey={pick.teamKey} season={season} algorithm={algorithm} className="flex items-center gap-[var(--spacing-sm)]">
          <span className="numeric-cell">{teamLabel(pick.teamKey)}</span>
          <TotalSigmaValue whole
            total={pick.total}
            totalTier={resolveMetricTier(pick.total, TOTAL_KEY, tierCuts)}
            // No Sigma cut is published, so Sigma uses its percentile.
            sigma={pick.sigma !== undefined ? { value: pick.sigma.value, tier: tierForPercentile(pick.sigma.percentile) } : undefined}
          />
          {labelled && <span className="text-role-label text-[var(--color-text-muted)]">{"(backup)"}</span>}
        </TeamLink>
      ))}
    </span>
  );
}

/**
 * The Combined Total cell. Its tier is an estimate, so a tiered cell carries the
 * disclosure in `title` and `aria-label`. The Sigma half is `neutral` because no
 * percentile exists for a three team band.
 */
function CombinedCell({ metric, approx, sigma }: { metric: DisplayMetric | undefined; approx: Tier | undefined; sigma: number | undefined }) {
  const boxed = approx !== undefined;
  // `role="group"` is needed: `aria-label` is not allowed on a span with no role,
  // and browsers drop it.
  return (
    <span
      role={boxed ? "group" : undefined}
      className="flex items-center gap-[var(--spacing-xs)]"
      title={boxed ? ALLIANCE_APPROX_TIER_DISCLOSURE : undefined}
      aria-label={boxed ? ALLIANCE_APPROX_TIER_DISCLOSURE : undefined}
    >
      <TotalSigmaValue whole total={metric} totalTier={approx} sigma={sigma !== undefined ? { value: sigma, neutral: true } : undefined} />
    </span>
  );
}

/**
 * Whether any row has a fourth pick. The column shows for the whole table or not
 * at all.
 */
function hasAnyBackupPick(rows: readonly AllianceRow[]): boolean {
  return rows.some((row) => row.picks.slice(ALLIANCE_COMBINED_PICK_COUNT).length > 0);
}

function buildAllianceColumns(
  algorithmId: string,
  season: number,
  showBackupColumn: boolean,
  backupLabelled: boolean,
  tierCuts: SeasonTierCuts | undefined
) {
  // `algorithmId` was validated by the route's search schema.
  const algorithm = algorithmId as PublishedAlgorithmId;
  const headers = alliancesColumnHeaders(algorithmId);

  return columnHelper.columns([
    columnHelper.accessor("allianceNumber", {
      id: "allianceNumber",
      header: headers[0],
      // Kept narrow so the SPR table fits the card without scrolling Record away.
      size: 40,
      cell: (info) => <span className="numeric-cell">{info.getValue()}</span>,
    }),
    columnHelper.accessor((row) => row.picks[0], {
      id: "pick0",
      header: headers[1],
      size: pickColumnWidth(algorithmId),
      cell: (info) => <PickCell pick={info.getValue()} season={season} algorithm={algorithm} tierCuts={tierCuts} />,
    }),
    columnHelper.accessor((row) => row.picks[1], {
      id: "pick1",
      header: headers[2],
      size: pickColumnWidth(algorithmId),
      cell: (info) => <PickCell pick={info.getValue()} season={season} algorithm={algorithm} tierCuts={tierCuts} />,
    }),
    columnHelper.accessor((row) => row.picks[2], {
      id: "pick2",
      header: headers[3],
      size: pickColumnWidth(algorithmId),
      cell: (info) => <PickCell pick={info.getValue()} season={season} algorithm={algorithm} tierCuts={tierCuts} />,
    }),
    // The skeleton cannot know this and always renders all seven.
    ...(showBackupColumn
      ? [
          columnHelper.accessor((row) => row.picks.slice(ALLIANCE_COMBINED_PICK_COUNT), {
            id: "pickBackup",
            header: headers[4],
            size: backupColumnWidth(algorithmId, backupLabelled),
            cell: (info) => <BackupCell picks={info.getValue()} season={season} algorithm={algorithm} labelled={backupLabelled} tierCuts={tierCuts} />,
          }),
        ]
      : []),
    columnHelper.accessor("combined", {
      id: "combined",
      header: headers[5],
      size: combinedColumnWidth(algorithmId),
      cell: (info) => <CombinedCell metric={info.getValue()} approx={info.row.original.combinedApproxTier} sigma={info.row.original.combinedSigma} />,
    }),
    columnHelper.accessor("record", {
      id: "record",
      header: headers[6],
      // Wide enough for the "RECORD" header and a record like "6-4-1".
      size: 72,
      cell: (info) => <span className="numeric-cell">{formatAllianceRecord(info.getValue())}</span>,
    }),
  ]);
}

export interface AlliancesTabProps {
  artifact: EventArtifact;
  algorithmId: string;
  season: number;
}

export const ALLIANCES_SKELETON_ROW_COUNT = 6;

/**
 * Pending state. It always shows seven headers, because it cannot know whether
 * there will be a backup column.
 */
export function AlliancesTabSkeleton({ algorithmId, season }: { algorithmId: string; season: number }) {
  void season;
  // Same headers as the live table, so nothing shifts when data lands.
  const headers = alliancesColumnHeaders(algorithmId);
  return (
    <div data-testid="alliances-table-scroll" className="data-card w-fit max-w-full min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain">
      <table style={{ width: "100%", tableLayout: "fixed", borderCollapse: "separate", borderSpacing: 0 }}>
        <TableHeader>
          <TableRow>
            {headers.map((label) => (
              <TableHead key={label} className="text-role-label truncate">
                {label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          <SkeletonRows rows={ALLIANCES_SKELETON_ROW_COUNT} columns={headers.length} />
        </TableBody>
      </table>
    </div>
  );
}

/**
 * The Alliances tab. The table has its own scroll region, a sibling of the tab
 * strip's. Artifact strings render as text only.
 */
export function AlliancesTab({ artifact, algorithmId, season }: AlliancesTabProps) {
  const isMobile = useIsMobile();
  const rows = useMemo(() => buildAllianceRows(artifact, algorithmId), [artifact, algorithmId]);
  const showBackupColumn = useMemo(() => hasAnyBackupPick(rows), [rows]);
  // An unknown eventType reads as not a Championship.
  const backupLabelled = !isChampionshipEventType(artifact.eventType);
  const columns = useMemo(
    () => buildAllianceColumns(algorithmId, season, showBackupColumn, backupLabelled, artifact.tierCuts),
    [algorithmId, season, showBackupColumn, backupLabelled, artifact.tierCuts]
  );

  const table = useTable({ features, columns, data: rows });

  const incompleteCount = rows.filter((row) => !row.combinable).length;

  const headers = alliancesColumnHeaders(algorithmId);
  const algorithm = algorithmId as PublishedAlgorithmId;
  const nicknames = useMemo(() => new Map([...(artifact.allianceTeams ?? []), ...artifact.teams].map((team) => [team.teamKey, team.nickname])), [artifact]);

  return (
    <div className="flex flex-col gap-[var(--spacing-md)]">
      {/* A phone gets one card per alliance: a row per pick, then the sum, so nothing scrolls sideways. */}
      {isMobile && (
        <ul data-testid="alliances-phone-list" className="flex flex-col gap-[var(--spacing-md)]">
          {rows.map((row) => (
            <li key={row.allianceNumber}>
              <Surface className="overflow-hidden">
                <div className="flex items-baseline justify-between gap-[var(--spacing-sm)] bg-[var(--color-bg-inset)] px-[var(--spacing-md)] py-[var(--spacing-sm)]">
                  <h2 className="text-role-body font-semibold">Alliance {row.allianceNumber}</h2>
                  {row.record !== undefined && <span className="text-role-small text-[var(--color-text-muted)] tabular-nums">{formatAllianceRecord(row.record)} in playoffs</span>}
                </div>
                {row.picks.map((pick, index) => (
                  <TeamLink key={pick.teamKey} teamKey={pick.teamKey} season={season} algorithm={algorithm} className={PHONE_ROW_CLASS}>
                    <span className="text-role-small text-[var(--color-text-muted)]">{index >= ALLIANCE_COMBINED_PICK_COUNT && backupLabelled ? "Backup" : headers[Math.min(index, ALLIANCE_COMBINED_PICK_COUNT) + 1]}</span>
                    <span className="truncate">
                      <span className="font-semibold tabular-nums">{teamLabel(pick.teamKey)}</span> <span className="text-[var(--color-text-muted)]">{teamNickname(pick.teamKey, nicknames.get(pick.teamKey))}</span>
                    </span>
                    {pick.total !== undefined && (
                      <span className={`metric-tier metric-tier--${resolveMetricTier(pick.total, TOTAL_KEY, artifact.tierCuts) ?? "common"} min-w-0! font-semibold whitespace-nowrap`}>{formatRating(pick.total.value, pick.sigma?.value)}</span>
                    )}
                  </TeamLink>
                ))}
                {row.combined !== undefined && (
                  <div className={PHONE_ROW_CLASS}>
                    <span className="col-span-2 font-semibold">{row.picks.length > ALLIANCE_COMBINED_PICK_COUNT ? "Combined, first three" : "Combined"}</span>
                    <span
                      role={row.combinedApproxTier !== undefined ? "group" : undefined}
                      title={row.combinedApproxTier !== undefined ? ALLIANCE_APPROX_TIER_DISCLOSURE : undefined}
                      aria-label={row.combinedApproxTier !== undefined ? ALLIANCE_APPROX_TIER_DISCLOSURE : undefined}
                      className={`metric-tier metric-tier--${row.combinedApproxTier ?? "common"} min-w-0! font-semibold whitespace-nowrap`}
                    >
                      {formatRating(row.combined.value, row.combinedSigma)}
                    </span>
                  </div>
                )}
              </Surface>
            </li>
          ))}
        </ul>
      )}
      {!isMobile && (
      <div data-testid="alliances-table-scroll" className="data-card w-fit max-w-full min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain">
        {/*
          `width` is the exact sum of the column sizes, never `100%`: with a fixed
          layout, 100% would spread the spare room back over every column.
        */}
        <table style={{ width: table.getTotalSize(), tableLayout: "fixed", borderCollapse: "separate", borderSpacing: 0 }}>
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <TableHead
                    key={header.id}
                    data-testid={`alliances-header-${header.column.id}`}
                    className="text-role-label truncate"
                    style={{
                      width: header.getSize(),
                      background: "var(--color-bg-surface)",
                    }}
                  >
                    <table.FlexRender header={header} />
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows.map((row) => (
              <TableRow key={row.id} data-testid="alliances-row" data-alliance-number={row.original.allianceNumber}>
                {row.getAllCells().map((cell) => (
                  <TableCell key={cell.id} data-testid={`alliances-cell-${cell.column.id}`} className="text-role-body">
                    <table.FlexRender cell={cell} />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </table>
      </div>
      )}
      {incompleteCount > 0 && (
        <div
          data-testid="alliances-incomplete-notice"
          className="flex items-center gap-[var(--spacing-sm)] rounded-[var(--radius)] bg-[var(--color-bg-inset)] px-[var(--spacing-md)] py-[var(--spacing-sm)] text-role-body text-[var(--color-text-muted)]"
        >
          <InfoIcon aria-hidden="true" className="size-4 shrink-0" />
          <span>{alliancesIncompleteNotice(incompleteCount, rows.length, algorithmDisplayLabel(algorithmId as PublishedAlgorithmId))}</span>
        </div>
      )}
    </div>
  );
}
