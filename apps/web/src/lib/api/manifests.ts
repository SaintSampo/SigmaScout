/**
 * The algorithms manifest fetcher. It declares its own narrow schema on purpose:
 * importing the harness's would pull the whole harness into the browser bundle.
 */
import { z } from "zod";
import { artifactUrl } from "../artifactOrigin.js";

/** Must match the key in `apps/worker/src/liveWindows.ts` and `packages/harness/publish.ts`. */
export const ALGORITHMS_MANIFEST_KEY = "v1/manifest/algorithms.json";

const AlgorithmManifestEntryClientSchema = z.object({
  id: z.string().min(1),
  /** `{codeVersion}+{paramSetName}`. */
  version: z.string().min(1),
  codeVersion: z.string().min(1),
  paramSetName: z.string().min(1),
});

export const AlgorithmsManifestClientSchema = z.object({
  schemaVersion: z.number().int(),
  generation: z.string().min(1),
  computedAt: z.string().min(1),
  algorithms: z.array(AlgorithmManifestEntryClientSchema),
});

export type AlgorithmsManifestClient = z.infer<typeof AlgorithmsManifestClientSchema>;

export class AlgorithmsManifestFetchError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`fetchAlgorithmsManifest: failed with HTTP ${status}`);
    this.name = "AlgorithmsManifestFetchError";
    this.status = status;
  }
}

export class AlgorithmsManifestValidationError extends Error {
  constructor(cause: unknown) {
    super(`fetchAlgorithmsManifest: failed schema validation: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "AlgorithmsManifestValidationError";
  }
}

export async function fetchAlgorithmsManifest(): Promise<AlgorithmsManifestClient> {
  const res = await fetch(artifactUrl(ALGORITHMS_MANIFEST_KEY));
  if (!res.ok) {
    throw new AlgorithmsManifestFetchError(res.status);
  }
  const body: unknown = await res.json();
  try {
    return AlgorithmsManifestClientSchema.parse(body);
  } catch (err) {
    throw new AlgorithmsManifestValidationError(err);
  }
}

/** The manifest only changes at a publish. */
const ALGORITHMS_MANIFEST_STALE_TIME_MS = 30 * 60 * 1000;

export function algorithmsManifestQueryOptions() {
  return {
    queryKey: ["algorithms-manifest"] as const,
    queryFn: fetchAlgorithmsManifest,
    staleTime: ALGORITHMS_MANIFEST_STALE_TIME_MS,
        // On failure the dropdown keeps the built in list, so one retry is enough.
    retry: 1,
  };
}
