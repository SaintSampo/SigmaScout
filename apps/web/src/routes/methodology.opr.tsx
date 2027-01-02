import { MethodologyPage } from "../components/methodology/MethodologyPage.js";
import { createFileRoute } from "@tanstack/react-router";
import { OprPage } from "../components/methodology/RatingFactsPage.js";
import { OPR_PAGE_TITLE } from "../components/methodology/ratingFactsContent.js";

/** Static text; fetches nothing. */
export const Route = createFileRoute("/methodology/opr")({
  component: () => (
    <MethodologyPage title={OPR_PAGE_TITLE}>
      <OprPage />
    </MethodologyPage>
  ),
});
