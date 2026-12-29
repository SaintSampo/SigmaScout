import { MethodologyPage } from "../components/methodology/MethodologyPage.js";
import { createFileRoute } from "@tanstack/react-router";
import { SprPage } from "../components/methodology/SprPage.js";
import { SPR_PAGE_TITLE } from "../components/methodology/sprContent.js";

/** "What is SPR?". Static text; fetches nothing. */
export const Route = createFileRoute("/methodology/spr")({
  component: MethodologySprPage,
});

function MethodologySprPage() {
  return (
    <MethodologyPage title={SPR_PAGE_TITLE}>
      <SprPage />
    </MethodologyPage>
  );
}
