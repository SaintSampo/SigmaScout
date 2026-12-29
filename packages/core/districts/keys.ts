/**
 * The two TBA key shapes, declared once for the Worker and the browser. Pure.
 *
 * The two patterns are equal today but stay separate: they name different
 * vocabularies, and narrowing one must not silently change the other.
 */

/**
 * TBA district key, e.g. `2026pnw`. Validate before it becomes a TBA URL path,
 * an R2 object key or a fetch URL.
 */
export const DISTRICT_KEY_PATTERN = /^\d{4}[a-z0-9]+$/;

/** TBA event key, e.g. `2026wabon`. */
export const EVENT_KEY_PATTERN = /^\d{4}[a-z0-9]+$/;
