import { createRootRoute, Outlet } from "@tanstack/react-router";
import { RootSearchSchema } from "../lib/searchParams.js";
import { Ribbon } from "../components/ribbon/Ribbon.js";
import { BottomNav } from "@/components/kit/BottomNav";
import { useIsCompactChrome } from "@/lib/breakpoints";

/**
 * The root layout: ribbon, page, sponsor line, and on a narrow screen the
 * bottom bar. `year` and `algorithm` are validated here once, before any page reads
 * them. The layout itself fetches nothing.
 */
function RootLayout() {
  // Rendered only when the ribbon has dropped its links, not hidden with CSS,
  // so a page never holds two "Primary" navs.
  const isCompact = useIsCompactChrome();
  return (
    // `overflow-x-clip`, not `-hidden`: `hidden` would turn this into a
    // vertical scroll container the moment its content matched the viewport.
    <div className="flex min-h-screen flex-col overflow-x-clip">
      <Ribbon />
      <div className="min-w-0 flex-1">
        <Outlet />
      </div>
      {/* One quiet sponsor line. The flex column keeps it at the bottom of a short page. */}
      <footer className="mt-[var(--spacing-2xl)] flex items-center justify-center gap-[var(--spacing-sm)] border-t border-[var(--color-border)] bg-[var(--color-bg-surface)] px-[var(--spacing-md)] py-[var(--spacing-sm)]">
        <span className="text-role-label text-[var(--color-text-muted)]">Sponsored by</span>
        <a href="https://www.alfredosys.com/" target="_blank" rel="noopener noreferrer" aria-label="Alfredo Systems" className="inline-flex items-center">
          <img src="/alfredo-systems.webp" alt="Alfredo Systems" width={90} height={32} loading="lazy" decoding="async" className="h-8 w-auto" />
        </a>
      </footer>
      {isCompact && <BottomNav />}
    </div>
  );
}

export const Route = createRootRoute({
  validateSearch: RootSearchSchema,
  component: RootLayout,
});
