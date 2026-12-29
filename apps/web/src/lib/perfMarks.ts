/**
 * Performance marks. They split Teams page load into network time and render
 * time, and time search keystrokes. Every helper does nothing without the
 * Performance API (jsdom).
 */

const ARTIFACT_PARSED_MARK = "artifact-parsed";
const FIRST_ROWS_RENDERED_MARK = "first-rows-rendered";
const PARSE_TO_PAINT_MEASURE = "parse-to-paint";

const SEARCH_KEYSTROKE_MARK = "search-keystroke";
const SEARCH_RESULTS_RENDERED_MARK = "search-results-rendered";
const SEARCH_KEYSTROKE_TO_RENDER_MEASURE = "search-keystroke-to-render";

function hasPerformanceMark(): boolean {
  return typeof performance !== "undefined" && typeof performance.mark === "function";
}

/** Call as soon as the Teams artifact parses. */
export function markArtifactParsed(): void {
  if (!hasPerformanceMark()) return;
  performance.mark(ARTIFACT_PARSED_MARK);
}

/** Call when the Teams route first commits real rows. */
export function markFirstRowsRendered(): void {
  if (!hasPerformanceMark()) return;
  performance.mark(FIRST_ROWS_RENDERED_MARK);
}

/** Milliseconds from `artifact-parsed` to `first-rows-rendered`, or undefined. */
export function measureParseToPaint(): number | undefined {
  if (!hasPerformanceMark() || typeof performance.measure !== "function" || typeof performance.getEntriesByName !== "function") {
    return undefined;
  }
  const hasParsedMark = performance.getEntriesByName(ARTIFACT_PARSED_MARK, "mark").length > 0;
  const hasRenderedMark = performance.getEntriesByName(FIRST_ROWS_RENDERED_MARK, "mark").length > 0;
  if (!hasParsedMark || !hasRenderedMark) return undefined;

  try {
    performance.measure(PARSE_TO_PAINT_MEASURE, ARTIFACT_PARSED_MARK, FIRST_ROWS_RENDERED_MARK);
  } catch {
    return undefined;
  }

  const measures = performance.getEntriesByName(PARSE_TO_PAINT_MEASURE, "measure");
  return measures[measures.length - 1]?.duration;
}

/** Call at the start of the search keystroke handler, before any work. */
export function markSearchKeystroke(): void {
  if (!hasPerformanceMark()) return;
  performance.mark(SEARCH_KEYSTROKE_MARK);
}

/** Call once the results for the new query have committed. */
export function markSearchResultsRendered(): void {
  if (!hasPerformanceMark()) return;
  performance.mark(SEARCH_RESULTS_RENDERED_MARK);
}

/** Milliseconds from the last keystroke to its rendered results, or undefined. */
export function measureSearchKeystrokeToRender(): number | undefined {
  if (!hasPerformanceMark() || typeof performance.measure !== "function" || typeof performance.getEntriesByName !== "function") {
    return undefined;
  }
  const hasKeystrokeMark = performance.getEntriesByName(SEARCH_KEYSTROKE_MARK, "mark").length > 0;
  const hasRenderedMark = performance.getEntriesByName(SEARCH_RESULTS_RENDERED_MARK, "mark").length > 0;
  if (!hasKeystrokeMark || !hasRenderedMark) return undefined;

  try {
    performance.measure(SEARCH_KEYSTROKE_TO_RENDER_MEASURE, SEARCH_KEYSTROKE_MARK, SEARCH_RESULTS_RENDERED_MARK);
  } catch {
    return undefined;
  }

  const measures = performance.getEntriesByName(SEARCH_KEYSTROKE_TO_RENDER_MEASURE, "measure");
  return measures[measures.length - 1]?.duration;
}
