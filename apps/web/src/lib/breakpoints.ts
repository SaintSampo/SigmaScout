import { useEffect, useState } from "react";

/** Live media query match. False without `matchMedia`. */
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

/** The phone/desktop line, same as Tailwind `md:`. 768px counts as desktop. */
export const MOBILE_BREAKPOINT_PX = 768;

export function useIsMobile(): boolean {
  return useMediaQuery(`(max-width: ${MOBILE_BREAKPOINT_PX - 1}px)`);
}

/** Below this the ribbon goes compact with a bottom bar. Same as Tailwind `lg:`. Page layouts still switch at `MOBILE_BREAKPOINT_PX`. */
export const COMPACT_CHROME_BREAKPOINT_PX = 1024;

export function useIsCompactChrome(): boolean {
  return useMediaQuery(`(max-width: ${COMPACT_CHROME_BREAKPOINT_PX - 1}px)`);
}

/** Narrowest viewport where the metric first column order (338px) fits. */
export const F3_METRIC_FIRST_MIN_VIEWPORT_PX = 380;

export function useIsF3MetricFirstWidth(): boolean {
  return useMediaQuery(`(min-width: ${F3_METRIC_FIRST_MIN_VIEWPORT_PX}px)`);
}
