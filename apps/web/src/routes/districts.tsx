import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { LineTabsList, LineTabsTrigger } from "@/components/kit/LineTabs";
import { PageHeader } from "@/components/kit/PageHeader";
import { Skeleton } from "@/components/ui/skeleton";
import { DistrictsSearchSchema, type DistrictTab } from "../lib/searchParams.js";
import { districtQueryOptions, districtRosterQueryOptions, districtsIndexQueryOptions } from "../lib/api/districts.js";
import { ArtifactFetchError } from "../lib/api/errors.js";
import { EmptyState, ErrorState, GameNotOutState } from "../components/StateViews.js";
import { GAME_NOT_OUT_LOCKS_BODY, isRosterOnlySeason } from "../lib/seasonGame.js";
import { DistrictSelect } from "../components/districts/DistrictSelect.js";
import { sameDistrictKey } from "../lib/districtNames.js";
import { ChampLocksLedger } from "../components/districts/ChampLocksLedger.js";
import { DistrictLedger } from "../components/districts/DistrictLedger.js";
import { DistrictRosterView } from "../components/districts/DistrictRosterView.js";
import { CHAMP_LEDGER_TAB_LABEL, DISTRICT_LEDGER_TAB_LABEL } from "../components/districts/districtLedgerCopy.js";
import { locksTabCounts, mergeLocksTabReport, type LocksTabLockedReport, type LocksTabReportedCounts } from "../components/districts/locksTabCounts.js";
import type { DistrictArtifact } from "../../../../packages/harness/pageArtifacts.js";

/** The Locks page. District files ignore the algorithm; it is carried so team links keep it. */
export const Route = createFileRoute("/districts")({
  validateSearch: DistrictsSearchSchema,
  component: DistrictsPage,
});

const TABS: readonly { id: DistrictTab; label: string; countTestId: string; count: "district" | "champ" }[] = [
  { id: "road-to-district-champs", label: DISTRICT_LEDGER_TAB_LABEL, countTestId: "district-locks-tab-count", count: "district" },
  { id: "champ-locks", label: CHAMP_LEDGER_TAB_LABEL, countTestId: "champ-locks-tab-count", count: "champ" },
];

function LoadingBlocks() {
  return (
    <div className="flex flex-col gap-[var(--spacing-md)]">
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}

function DistrictsPage() {
  const { year, algorithm, district, tab } = Route.useSearch();
  const navigate = Route.useNavigate();

  // No game yet means no points: the district is read from its roster file and the Locks tabs stay off.
  const rosterOnly = isRosterOnlySeason(year);

  const indexQuery = useQuery({ ...districtsIndexQueryOptions({ year }), placeholderData: keepPreviousData });

  // District keys start with the year, so after a year change move to the same
  // district in the new list, or clear it. A re-keyed district moves the same
  // way, so old links still open.
  const indexForYear = indexQuery.isPlaceholderData ? undefined : indexQuery.data;
  const carriedDistrict = district === undefined || indexForYear === undefined ? undefined : sameDistrictKey(district, indexForYear.districts);
  const districtIsStale = district !== undefined && (!district.startsWith(String(year)) || (carriedDistrict !== undefined && carriedDistrict !== district));
  const effectiveDistrict = districtIsStale ? carriedDistrict : district;

  useEffect(() => {
    if (!districtIsStale || indexForYear === undefined) return;
    void navigate({ search: (prev) => ({ ...prev, district: carriedDistrict }), replace: true });
  }, [districtIsStale, indexForYear, carriedDistrict, navigate]);

  // The page never picks a district itself.
  const districtQuery = useQuery({
    ...districtQueryOptions({ districtKey: effectiveDistrict ?? "", year }),
    enabled: effectiveDistrict !== undefined && !rosterOnly,
    placeholderData: keepPreviousData,
  });
  const rosterQuery = useQuery({
    ...districtRosterQueryOptions({ districtKey: effectiveDistrict ?? "", year }),
    enabled: effectiveDistrict !== undefined && rosterOnly,
  });

  // The open tab reports the Locked count its chips print, so the two agree. The
  // other tab uses what the district file alone supports.
  const [reportedCounts, setReportedCounts] = useState<LocksTabReportedCounts>({});
  const reportDistrictLocked = useCallback((report: LocksTabLockedReport) => setReportedCounts((prev) => mergeLocksTabReport(prev, "district", report)), []);
  const reportChampLocked = useCallback((report: LocksTabLockedReport) => setReportedCounts((prev) => mergeLocksTabReport(prev, "champ", report)), []);
  const tabCounts = useMemo(() => locksTabCounts(districtQuery.data, reportedCounts), [districtQuery.data, reportedCounts]);

  const indexError = indexQuery.error;
  const indexIs404 = indexError instanceof ArtifactFetchError && indexError.status === 404;
  const index = indexError === null ? indexQuery.data : undefined;

  const districtError = districtQuery.error;
  const districtIs404 = districtError instanceof ArtifactFetchError && districtError.status === 404;

  function panel(populated: (artifact: DistrictArtifact) => ReactNode): ReactNode {
    if (districtIs404) {
      return <EmptyState heading={`No published district data for ${effectiveDistrict ?? ""} yet`} body="This usually means the district hasn't been published yet. Check back shortly." />;
    }
    if (districtError) return <ErrorState resource={`district ${effectiveDistrict ?? ""}`} onRetry={() => void districtQuery.refetch()} />;
    if (districtQuery.isPending || districtQuery.data === undefined) return <LoadingBlocks />;
    return populated(districtQuery.data);
  }

  const showTabs = !rosterOnly && index !== undefined && effectiveDistrict !== undefined;

  function rosterPanel(): ReactNode {
    const rosterError = rosterQuery.error;
    if (rosterError instanceof ArtifactFetchError && rosterError.status === 404) {
      return <EmptyState heading={`No published district data for ${effectiveDistrict ?? ""} yet`} body="This usually means the district hasn't been published yet. Check back shortly." />;
    }
    if (rosterError) return <ErrorState resource={`district ${effectiveDistrict ?? ""}`} onRetry={() => void rosterQuery.refetch()} />;
    if (rosterQuery.data === undefined) return <LoadingBlocks />;
    return <DistrictRosterView artifact={rosterQuery.data} algorithm={algorithm} />;
  }

  function renderBody(): ReactNode {
    // A roster season with no district list yet has nothing to show but the plain reason.
    if (rosterOnly && indexIs404) return <GameNotOutState season={year} body={GAME_NOT_OUT_LOCKS_BODY} />;
    if (indexIs404) return <EmptyState heading="No published district data yet" body="This usually means districts haven't been published for this year yet. Check back shortly." />;
    if (indexError !== null) return <ErrorState resource="district list" year={year} onRetry={() => void indexQuery.refetch()} />;
    if (index === undefined || (districtIsStale && indexForYear === undefined)) return <LoadingBlocks />;
    if (effectiveDistrict === undefined) {
      return <EmptyState heading="Pick a district" body={rosterOnly ? "Choose a district above to see its teams and events." : "Choose a district above to see its district and championship locks."} />;
    }
    if (rosterOnly) return rosterPanel();
    return (
      <>
        <TabsContent value="road-to-district-champs" data-testid="road-to-district-champs-panel" className="min-w-0">
          {panel((artifact) => (
            <DistrictLedger artifact={artifact} algorithm={algorithm} season={year} onLockedCount={reportDistrictLocked} />
          ))}
        </TabsContent>
        <TabsContent value="champ-locks" data-testid="champ-locks-panel" className="min-w-0">
          {panel((artifact) => (
            <ChampLocksLedger artifact={artifact} algorithm={algorithm} season={year} onLockedCount={reportChampLocked} />
          ))}
        </TabsContent>
      </>
    );
  }

  return (
    <Tabs value={tab} onValueChange={(value) => void navigate({ search: (prev) => ({ ...prev, tab: value as DistrictTab }) })} className="gap-0">
      <PageHeader
        title="Locks"
        aside={
          index !== undefined && (
            <DistrictSelect districts={index.districts} value={effectiveDistrict} onValueChange={(districtKey) => void navigate({ search: (prev) => ({ ...prev, district: districtKey }) })} />
          )
        }
        tabs={
          showTabs && (
            <LineTabsList className="flex-nowrap border-b-0">
              {TABS.map(({ id, label, countTestId, count }) => (
                // On a phone the count sits under its label, so both tabs fit on one row.
                <LineTabsTrigger key={id} value={id} className="flex-col items-start gap-0 pb-[var(--spacing-sm)] md:flex-row md:items-center md:gap-[var(--spacing-sm)] md:pb-0">
                  {label}
                  {tabCounts !== undefined && (
                    <span data-testid={countTestId} className="font-normal whitespace-nowrap text-[var(--color-text-muted)] tabular-nums">
                      {tabCounts[count]}
                    </span>
                  )}
                </LineTabsTrigger>
              ))}
            </LineTabsList>
          )
        }
      />
      <div className="mx-auto w-full max-w-[1200px] p-[var(--spacing-md)] md:p-[var(--spacing-lg)]">{renderBody()}</div>
    </Tabs>
  );
}
