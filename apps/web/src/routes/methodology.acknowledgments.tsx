import { MethodologyPage } from "../components/methodology/MethodologyPage.js";
import { createFileRoute } from "@tanstack/react-router";
import { AcknowledgmentsPage } from "../components/methodology/AcknowledgmentsPage.js";

/** Credits the projects SigmaScout is built on. Static: it fetches nothing. */
export const Route = createFileRoute("/methodology/acknowledgments")({
  component: MethodologyAcknowledgmentsPage,
});

function MethodologyAcknowledgmentsPage() {
  return (
    <MethodologyPage title="Acknowledgments">
      <AcknowledgmentsPage />
    </MethodologyPage>
  );
}
