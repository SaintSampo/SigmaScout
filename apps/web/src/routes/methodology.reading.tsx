import { MethodologyPage } from "../components/methodology/MethodologyPage.js";
import { createFileRoute } from "@tanstack/react-router";
import { ReadingPage } from "../components/methodology/ReadingPage.js";
import { READING_PAGE_TITLE } from "../components/methodology/readingContent.js";

/** Static text; fetches nothing. */
export const Route = createFileRoute("/methodology/reading")({
  component: () => (
    <MethodologyPage title={READING_PAGE_TITLE}>
      <ReadingPage />
    </MethodologyPage>
  ),
});
