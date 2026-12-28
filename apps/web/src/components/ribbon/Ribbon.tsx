import { Link } from "@tanstack/react-router";
import { useIsCompactChrome, useIsMobile } from "@/lib/breakpoints";
import { preserveSearch } from "@/lib/preserveSearch";
import { YearSelect } from "./YearSelect.js";
import { AlgorithmSelect } from "./AlgorithmSelect.js";
import { SearchBox } from "../search/SearchBox.js";

/**
 * The top ribbon. On desktop: wordmark, the four sections, both global
 * dropdowns and search. On a phone it drops the sections, which `BottomNav`
 * carries instead. It is static chrome and is never gated on a fetch.
 */
const NAV_LINKS = [
  { to: "/teams", label: "Teams" },
  { to: "/events", label: "Events" },
  { to: "/districts", label: "Locks" },
  { to: "/methodology", label: "How it works" },
] as const;

/**
 * The active-link indicator: on the dark green bar the active link is WHITE
 * with a light green (`--ribbon-accent`) underline; inactive links are
 * translucent white. The page-level `--color-accent` never appears in this
 * component — the ribbon has its own token vocabulary (theme.css
 * `--ribbon-*` block).
 */
const ACTIVE_LINK_CLASS =
  "text-role-ribbon-nav whitespace-nowrap border-b-2 border-[var(--ribbon-accent)] pb-[6px] text-[var(--ribbon-ink)] transition-colors";
const INACTIVE_LINK_CLASS =
  "text-role-ribbon-nav whitespace-nowrap border-b-2 border-transparent pb-[6px] text-[var(--ribbon-ink-muted)] transition-colors hover:text-[var(--ribbon-ink)]";

function NavLinks() {
  // Four explicit links, not a map: each `to` needs its own literal route
  // path for the router's typed `search` prop to check.
  return (
    <nav aria-label="Primary" className="flex items-center gap-[var(--spacing-md)]">
      <Link to="/teams" search={preserveSearch} className={INACTIVE_LINK_CLASS} activeProps={{ className: ACTIVE_LINK_CLASS }}>
        {NAV_LINKS[0].label}
      </Link>
      <Link to="/events" search={preserveSearch} className={INACTIVE_LINK_CLASS} activeProps={{ className: ACTIVE_LINK_CLASS }}>
        {NAV_LINKS[1].label}
      </Link>
      <Link to="/districts" search={preserveSearch} className={INACTIVE_LINK_CLASS} activeProps={{ className: ACTIVE_LINK_CLASS }}>
        {NAV_LINKS[2].label}
      </Link>
      <Link to="/methodology" search={preserveSearch} className={INACTIVE_LINK_CLASS} activeProps={{ className: ACTIVE_LINK_CLASS }}>
        {NAV_LINKS[3].label}
      </Link>
    </nav>
  );
}

/** The GitHub mark, desktop only. Chrome, not navigation, so it never carries the active underline. */
function GitHubLink() {
  return (
    <a
      href="https://github.com/SaintSampo/SigmaScout"
      target="_blank"
      rel="noopener noreferrer"
      aria-label="SigmaScout on GitHub"
      className="flex shrink-0 items-center justify-center text-[var(--ribbon-ink-muted)] transition-colors hover:text-[var(--ribbon-ink)]"
    >
      <svg width="20" height="20" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
      </svg>
    </a>
  );
}

function GlobalSelects() {
  return (
    <div className="flex min-w-0 shrink items-center gap-[var(--spacing-sm)]">
      <YearSelect />
      <AlgorithmSelect />
    </div>
  );
}

export function Ribbon() {
  const isCompact = useIsCompactChrome();
  const isMobile = useIsMobile();

  // The wordmark is the way home. The Σ wears the ribbon's light-green
  // accent — the one place the site's raw green seed color gets used
  // near-raw, because it passes contrast on the dark bar (it never does on
  // white). The grey "Beta" tag sits right after the wordmark, as a sibling
  // `span` OUTSIDE the `Link` on purpose — the home link's accessible text
  // must stay exactly the wordmark, so the tag cannot live inside it. A
  // phone has no room for the tag and leaves it off.
  const wordmark = (
    <div className="flex shrink-0 items-baseline gap-[var(--spacing-sm)]">
      <Link to="/" search={preserveSearch} className="text-role-display shrink-0 truncate text-[var(--ribbon-ink)]">
        <span className="text-[var(--ribbon-accent)]">Σ</span>igmaScout
      </Link>
      {/* The tag and the GitHub mark need a wide bar; from 1024 to 1279 the room goes to the links and search. */}
      <span className="text-role-label hidden text-[var(--ribbon-ink-muted)] xl:inline">Beta</span>
    </div>
  );

  if (isCompact) {
    return (
      // One row on a phone or an upright tablet: the four sections live on
      // the bottom bar, so the ribbon holds only the way home, the two global
      // choices and search (an icon on a phone, the box on a tablet). `overflow-x-clip`, not `-hidden`: `hidden` would
      // make the header a scroll container and clip the search results.
      <header className="shadow-sm w-full max-w-full overflow-x-clip bg-[var(--ribbon-bg)] px-[var(--spacing-md)] py-[var(--spacing-sm)]">
        <div className="flex min-w-0 items-center gap-[var(--spacing-sm)]">
          <Link to="/" search={preserveSearch} className="shrink-0 text-[20px] leading-none font-semibold tracking-tight text-[var(--ribbon-ink)]">
            <span className="text-[var(--ribbon-accent)]">Σ</span>igmaScout
          </Link>
          <span className="flex-1" />
          <GlobalSelects />
          {/* The phone icon's 44px tap target overhangs the gutter so its glyph lines up with the page edge. */}
          <div className={isMobile ? "-mr-[14px] flex shrink-0" : "min-w-0 shrink"}>
            <SearchBox tone="ribbon" />
          </div>
        </div>
      </header>
    );
  }

  return (
    <header className="shadow-sm w-full max-w-full overflow-x-clip bg-[var(--ribbon-bg)] px-[var(--spacing-lg)] py-[var(--spacing-md)]">
      <div className="flex min-w-0 items-center justify-between gap-[var(--spacing-md)] xl:gap-[var(--spacing-lg)]">
        {wordmark}
        <NavLinks />
        <GlobalSelects />
        {/* Grouped so `justify-between` can't spread the GitHub icon toward
            the ribbon's center — it must hug the search box. */}
        <div className="flex min-w-0 shrink items-center gap-[var(--spacing-md)]">
          <div className="hidden xl:flex">
            <GitHubLink />
          </div>
          <SearchBox tone="ribbon" className="w-52 min-w-40 shrink xl:w-64" />
        </div>
      </div>
    </header>
  );
}
