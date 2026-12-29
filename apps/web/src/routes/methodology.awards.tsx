import { MethodologyPage } from "../components/methodology/MethodologyPage.js";
import { createFileRoute } from "@tanstack/react-router";
import { AwardsPage } from "../components/methodology/AwardsPage.js";
import { AWARDS_PAGE_TITLE } from "../components/methodology/awardsContent.js";

/** Whether FRC awards can be predicted. All numbers are fixed text in `awardsContent.ts`. */
export const Route = createFileRoute("/methodology/awards")({
  component: MethodologyAwardsPage,
});

function MethodologyAwardsPage() {
  return (
    <MethodologyPage title={AWARDS_PAGE_TITLE}>
      <AwardsPage />
    </MethodologyPage>
  );
}
