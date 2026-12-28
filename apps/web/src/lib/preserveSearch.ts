import { RootSearchSchema } from "./searchParams.js";

const GLOBAL_SEARCH_KEYS = Object.keys(RootSearchSchema.shape);

/**
 * A `Link` search updater that carries only the site-wide params (year,
 * algorithm) across a navigation. Page-owned params stay behind: carrying
 * them would leak, say, the Locks page's `?district=` into the Teams filter
 * of the same name.
 *
 * `Link` wants the target route's full search shape back and no router type
 * means "any route", hence the cast.
 */
export function preserveSearch(prev: Record<string, unknown>): never {
  const next: Record<string, unknown> = {};
  for (const key of GLOBAL_SEARCH_KEYS) {
    if (prev[key] !== undefined) next[key] = prev[key];
  }
  return next as never;
}
