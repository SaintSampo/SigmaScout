import { useEffect, useState } from "react";

/** Whether a media query matches now, kept current as the window resizes. False where `matchMedia` does not exist. */
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const list = window.matchMedia(query);
    const handleChange = () => setMatches(list.matches);
    handleChange();
    list.addEventListener("change", handleChange);
    return () => list.removeEventListener("change", handleChange);
  }, [query]);

  return matches;
}

/**
 * The one phone/desktop line. Tailwind's `md:` prefix is this same 768px,
 * so CSS and `useIsMobile` can never disagree about which side they are on.
 * Exactly 768px counts as desktop, matching `md:`.
 */
export const MOBILE_BREAKPOINT_PX = 768;

export function useIsMobile(): boolean {
  return useMediaQuery(`(max-width: ${MOBILE_BREAKPOINT_PX - 1}px)`);
}

/**
 * Below this width the ribbon cannot hold the four section links beside its
 * controls, so the chrome goes compact: a one-row ribbon and the bottom bar.
 * That covers phones and a tablet held upright. Tailwind's `lg:` is the same
 * 1024px. Page layouts still switch at `MOBILE_BREAKPOINT_PX`.
 */
export const COMPACT_CHROME_BREAKPOINT_PX = 1024;

export function useIsCompactChrome(): boolean {
  return useMediaQuery(`(max-width: ${COMPACT_CHROME_BREAKPOINT_PX - 1}px)`);
}

/**
 * The metric-first column order on a phone needs rank 56 + team 72 +
 * nickname 90 + metric 120 = 338px. A 390px phone's scroller holds that; the
 * narrowest phones' ~312px scroller does not, and falls back to the
 * record-first order. 380px is about the narrowest viewport that fits.
 */
export const F3_METRIC_FIRST_MIN_VIEWPORT_PX = 380;

/** True on a phone wide enough for the metric-first order. */
export function useIsF3MetricFirstWidth(): boolean {
  return useMediaQuery(`(min-width: ${F3_METRIC_FIRST_MIN_VIEWPORT_PX}px)`);
}
