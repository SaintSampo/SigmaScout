/** Fetch errors. They carry `resource` and `year` for the "Couldn't load {resource} for {year}." copy. */
export class ArtifactFetchError extends Error {
  readonly resource: string;
  readonly year: number;
  readonly status: number;

  constructor(resource: string, year: number, status: number) {
    super(`fetchArtifact: "${resource}" for ${year} failed with HTTP ${status}`);
    this.name = "ArtifactFetchError";
    this.resource = resource;
    this.year = year;
    this.status = status;
  }
}

export class ArtifactValidationError extends Error {
  readonly resource: string;
  readonly year: number;

  constructor(resource: string, year: number, cause: unknown) {
    super(`fetchArtifact: "${resource}" for ${year} failed schema validation: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "ArtifactValidationError";
    this.resource = resource;
    this.year = year;
  }
}
