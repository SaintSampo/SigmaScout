import { MethodologyPage } from "../components/methodology/MethodologyPage.js";
import { createFileRoute } from "@tanstack/react-router";
import { EpaPage } from "../components/methodology/RatingFactsPage.js";
import { EPA_PAGE_TITLE } from "../components/methodology/ratingFactsContent.js";

/** Static text; fetches nothing. */
export const Route = createFileRoute("/methodology/epa")({
  component: () => (
    <MethodologyPage title={EPA_PAGE_TITLE}>
      <EpaPage />
    </MethodologyPage>
  ),
});
