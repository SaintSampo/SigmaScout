import { useSyncExternalStore } from "react";

/**
 * Makes 2px tick marks look equally heavy. At a fractional device pixel ratio,
 * ticks at different x offsets blur differently. Rounding to CSS pixels does
 * not help; snapping the left edge to a fixed phase of the device grid does.
 */

/**
 * Smallest whole CSS pixel count that is also whole device pixels (dpr 1.25
 * gives 4, 1.5 gives 2). Capped at 8, beyond which a mark would move too far.
 */
export function devicePixelPhaseStep(dpr: number): number {
  if (!Number.isFinite(dpr) || dpr <= 0) return 1;
  for (let step = 1; step <= 8; step++) {
    if (Math.abs(step * dpr - Math.round(step * dpr)) < 1e-6) return step;
  }
  return 1;
}

/** Pass the left edge, not the centre, or the fraction comes back. */
export function snapToDevicePixelPhase(cssPx: number, step: number): number {
  return Math.round(cssPx / step) * step;
}

/** All marks share one `matchMedia` listener; a page draws about 160 ticks. */
const listeners = new Set<() => void>();
let watched: MediaQueryList | undefined;

function currentRatio(): number {
  return typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
}

/** A resolution query only reports leaving its value, so re-arm after each change. */
function watch(): void {
  watched?.removeEventListener("change", onChange);
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
  watched = window.matchMedia(`(resolution: ${currentRatio()}dppx)`);
  watched.addEventListener("change", onChange);
}

function onChange(): void {
  watch();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) watch();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      watched?.removeEventListener("change", onChange);
      watched = undefined;
    }
  };
}

/** The snap step for the current display. 1 where `matchMedia` is missing. */
export function useDevicePixelPhaseStep(): number {
  const dpr = useSyncExternalStore(subscribe, currentRatio, () => 1);
  return devicePixelPhaseStep(dpr);
}
