import { createFileRoute, redirect } from "@tanstack/react-router";

/** Keeps old `/compare` links working. The `as never` is the same router type gap as `preserveSearch`. */
export const Route = createFileRoute("/compare")({
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/methodology/compare", search: (() => search) as never, replace: true });
  },
});
