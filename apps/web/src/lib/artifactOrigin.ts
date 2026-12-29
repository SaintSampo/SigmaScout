/**
 * The only place the artifact host is named: pages read straight from R2, never
 * the Worker. `VITE_ARTIFACT_ORIGIN` points at a local fixture server.
 */
export const ARTIFACT_ORIGIN: string = import.meta.env.VITE_ARTIFACT_ORIGIN ?? "https://data.sigmascout.org";

/** Full URL for a `v1/...` key. */
export function artifactUrl(key: string): string {
  return `${ARTIFACT_ORIGIN}/${key}`;
}
