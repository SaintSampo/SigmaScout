import { createFileRoute, Outlet } from "@tanstack/react-router";

/**
 * Exists only so the methodology pages nest under `/methodology`. Add no
 * chrome here: every child has its own container and `<h1>`.
 */
export const Route = createFileRoute("/methodology")({
  component: MethodologyLayout,
});

function MethodologyLayout() {
  return <Outlet />;
}
