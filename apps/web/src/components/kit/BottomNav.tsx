import { Link, useLocation } from "@tanstack/react-router";
import { preserveSearch } from "@/lib/preserveSearch";

const LINK_CLASS = "tap-target text-role-label flex items-center justify-center border-t-[3px] border-transparent py-[var(--spacing-sm)] text-center text-[var(--color-text-muted)]";
const ACTIVE_CLASS = "border-[var(--color-accent)]! text-[var(--color-text-primary)]!";

/** The four sections, and the page paths that belong to each: a team page is part of Teams, an event or a match part of Events. */
const SECTIONS = [
  { to: "/teams", label: "Teams", paths: ["/teams", "/team/"] },
  { to: "/events", label: "Events", paths: ["/events", "/event/", "/match/"] },
  { to: "/districts", label: "Locks", paths: ["/districts"] },
  { to: "/methodology", label: "How it works", paths: ["/methodology"] },
] as const;

/**
 * Narrow-screen navigation: the four sections on a bar at the bottom of the
 * screen, where a thumb reaches. The root layout mounts it only when the
 * ribbon has dropped its own links. The bottom padding clears the iPhone home indicator.
 */
export function BottomNav() {
  const { pathname } = useLocation();
  return (
    <nav aria-label="Primary" className="sticky bottom-0 z-30 grid grid-cols-4 border-t border-[var(--color-border)] bg-[var(--color-bg-surface)] pb-[env(safe-area-inset-bottom)]">
      {SECTIONS.map((section) => {
        const here = section.paths.some((path) => pathname.startsWith(path));
        return (
          <Link key={section.to} to={section.to} search={preserveSearch} aria-current={here ? "page" : undefined} className={here ? `${LINK_CLASS} ${ACTIVE_CLASS}` : LINK_CLASS}>
            {section.label}
          </Link>
        );
      })}
    </nav>
  );
}
