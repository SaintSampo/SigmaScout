/**
 * Fetcher for the EPA vs Statbotics page. One file for all seasons, so it has
 * its own error classes (the shared ones need a year).
 */
import { epaComparisonKey, EpaComparisonArtifactSchema, type EpaComparisonArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import { artifactUrl } from "../artifactOrigin.js";
import { markArtifactParsed } from "../perfMarks.js";

export class EpaComparisonFetchError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`fetchEpaComparisonArtifact: failed with HTTP ${status}`);
    this.name = "EpaComparisonFetchError";
    this.status = status;
  }
}

export class EpaComparisonValidationError extends Error {
  constructor(cause: unknown) {
    super(`fetchEpaComparisonArtifact: failed schema validation: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "EpaComparisonValidationError";
  }
}

export async function fetchEpaComparisonArtifact(): Promise<EpaComparisonArtifact> {
  const res = await fetch(artifactUrl(epaComparisonKey()));
  if (!res.ok) {
    throw new EpaComparisonFetchError(res.status);
  }
  const body: unknown = await res.json();
  try {
    const parsed = EpaComparisonArtifactSchema.parse(body);
    markArtifactParsed();
    return parsed;
  } catch (err) {
    throw new EpaComparisonValidationError(err);
  }
}

export function epaComparisonQueryOptions() {
  return {
    queryKey: ["epa-comparison"] as const,
    queryFn: fetchEpaComparisonArtifact,
  };
}
