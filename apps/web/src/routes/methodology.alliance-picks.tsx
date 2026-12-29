import { MethodologyPage } from "../components/methodology/MethodologyPage.js";
import { createFileRoute } from "@tanstack/react-router";
import { AlliancePicksPage } from "../components/methodology/AlliancePicksPage.js";
import { ALLIANCE_PICKS_PAGE_TITLE } from "../components/methodology/alliancePicksContent.js";

/** How the Locks simulation makes alliance picks. The pick table reads `PICK_POSITION_COUNTS`; the scores are typed in as data. */
export const Route = createFileRoute("/methodology/alliance-picks")({
  component: MethodologyAlliancePicksPage,
});

function MethodologyAlliancePicksPage() {
  return (
    <MethodologyPage title={ALLIANCE_PICKS_PAGE_TITLE}>
      <AlliancePicksPage />
    </MethodologyPage>
  );
}
