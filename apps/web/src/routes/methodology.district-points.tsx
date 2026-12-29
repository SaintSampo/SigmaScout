import { MethodologyPage } from "../components/methodology/MethodologyPage.js";
import { createFileRoute } from "@tanstack/react-router";
import { DistrictPointsPage } from "../components/methodology/DistrictPointsPage.js";
import { DISTRICT_LEDGER_PAGE_TITLE } from "../components/methodology/districtLedgerContent.js";

/** How the District Locks ledger predicts district points. The figures are fixed text; see `districtLedgerContent.ts`. */
export const Route = createFileRoute("/methodology/district-points")({
  component: MethodologyDistrictPointsPage,
});

function MethodologyDistrictPointsPage() {
  return (
    <MethodologyPage title={DISTRICT_LEDGER_PAGE_TITLE}>
      <DistrictPointsPage />
    </MethodologyPage>
  );
}
