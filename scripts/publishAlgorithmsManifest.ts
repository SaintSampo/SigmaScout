/**
 * Writes `v1/manifest/algorithms.json` by hand. That one key is overwritten in place, so during
 * an algorithm id rename it must name both ids at once, or the deployed browser or Worker loses
 * the one it looks up.
 *
 * `--dry-run` composes and prints without needing credentials.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import {
  AlgorithmManifestEntrySchema,
  AlgorithmsManifestSchema,
  type AlgorithmManifestEntry,
  type AlgorithmsManifest,
} from "../packages/harness/manifestSchemas.js";
import { putObject } from "../packages/harness/r2Client.js";

// Constants

/** Declared again here, not imported: the Worker, web app and publisher each keep their own copy and all must match. */
export const ALGORITHMS_MANIFEST_KEY = "v1/manifest/algorithms.json";

const DEFAULT_ORIGIN = "https://data.sigmascout.org";
const DEFAULT_BUCKET = "sigmascout-artifacts";

// Composition

/** A second entry for one id would leave consumers unable to tell them apart. */
export class DuplicateAlgorithmIdError extends Error {
  constructor(id: string) {
    super(
      `composeManifest: source manifest already carries an entry for algorithm id "${id}" — ` +
        `adding a second entry for the same id would leave a state no consumer's exact-id ` +
        `lookup could disambiguate`
    );
    this.name = "DuplicateAlgorithmIdError";
  }
}

export class EmptyManifestError extends Error {
  constructor() {
    super("composeManifest: composed manifest would carry zero algorithm entries — refusing to publish an empty manifest");
    this.name = "EmptyManifestError";
  }
}

/** The manifest read back from the public origin does not match what was just written. */
export class ManifestReadBackMismatchError extends Error {
  constructor(expected: readonly AlgorithmManifestEntry[], observed: readonly AlgorithmManifestEntry[]) {
    super(
      `publishAlgorithmsManifest: FATAL — post-write read-back of "${ALGORITHMS_MANIFEST_KEY}" does not match what ` +
        `this run just composed and published. Expected ${expected.length} entries ` +
        `[${expected.map((e) => `${e.id}@${e.version}`).join(", ")}], observed ${observed.length} entries ` +
        `[${observed.map((e) => `${e.id}@${e.version}`).join(", ")}]. Every browser page and Worker cron tick reads ` +
        `this exact key — do not trust this write until this is resolved.`
    );
    this.name = "ManifestReadBackMismatchError";
  }
}

/** `JSON.stringify` is safe here: both sides came through the schema, which fixes key order. */
function algorithmsMatch(expected: readonly AlgorithmManifestEntry[], observed: readonly AlgorithmManifestEntry[]): boolean {
  return JSON.stringify(expected) === JSON.stringify(observed);
}

export interface ComposeManifestMutations {
  /** Added as the last entry. */
  readonly addEntry?: AlgorithmManifestEntry;
  readonly dropId?: string;
}

/** A new manifest keeping `source`'s generation and stamps. Adds first, then drops, then validates. */
export function composeManifest(source: AlgorithmsManifest, mutations: ComposeManifestMutations): AlgorithmsManifest {
  let algorithms: AlgorithmManifestEntry[] = [...source.algorithms];

  if (mutations.addEntry !== undefined) {
    if (algorithms.some((entry) => entry.id === mutations.addEntry!.id)) {
      throw new DuplicateAlgorithmIdError(mutations.addEntry.id);
    }
    algorithms = [...algorithms, mutations.addEntry];
  }

  if (mutations.dropId !== undefined) {
    algorithms = algorithms.filter((entry) => entry.id !== mutations.dropId);
  }

  if (algorithms.length === 0) {
    throw new EmptyManifestError();
  }

  return AlgorithmsManifestSchema.parse({
    schemaVersion: source.schemaVersion,
    generation: source.generation,
    computedAt: source.computedAt,
    algorithms,
  });
}

// I/O

interface SavedManifestFile {
  readonly schemaVersion: number;
  readonly generation: string;
  readonly computedAt: string;
  readonly algorithms: readonly unknown[];
}

function readManifestFile(path: string): SavedManifestFile {
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  return raw as SavedManifestFile;
}

/** Cache busted read of the live manifest; no credentials. */
async function fetchLiveManifest(origin: string): Promise<AlgorithmsManifest> {
  const url = `${origin}/${ALGORITHMS_MANIFEST_KEY}?cb=${randomUUID()}`;
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`publishAlgorithmsManifest: GET ${url} -> HTTP ${res.status}`);
  }
  const body: unknown = await res.json();
  return AlgorithmsManifestSchema.parse(body);
}

/** The entry `id` from a saved manifest file. Throws if absent. */
function readEntryFromFile(path: string, id: string): AlgorithmManifestEntry {
  const saved = readManifestFile(path);
  const found = saved.algorithms.find((entry): entry is { id: string } => typeof entry === "object" && entry !== null && (entry as { id?: unknown }).id === id);
  if (found === undefined) {
    throw new Error(`publishAlgorithmsManifest: no entry with id "${id}" found in ${path}`);
  }
  return AlgorithmManifestEntrySchema.parse(found);
}

// CLI

interface CliOptions {
  readonly fromLive: boolean;
  readonly fromFile: string | undefined;
  readonly addFrom: string | undefined;
  readonly addId: string | undefined;
  readonly dropId: string | undefined;
  readonly out: string | undefined;
  readonly dryRun: boolean;
  readonly bucket: string;
  readonly origin: string;
}

function parseOptions(argv: readonly string[]): CliOptions {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      "from-live": { type: "boolean" },
      "from-file": { type: "string" },
      "add-from": { type: "string" },
      "add-id": { type: "string" },
      "drop-id": { type: "string" },
      out: { type: "string" },
      "dry-run": { type: "boolean" },
      bucket: { type: "string" },
      origin: { type: "string" },
    },
  });

  if (values["add-from"] !== undefined && values["add-id"] === undefined) {
    throw new Error("publishAlgorithmsManifest: --add-from requires --add-id");
  }
  if (values["add-id"] !== undefined && values["add-from"] === undefined) {
    throw new Error("publishAlgorithmsManifest: --add-id requires --add-from");
  }

  return {
    fromLive: values["from-file"] === undefined,
    fromFile: values["from-file"],
    addFrom: values["add-from"],
    addId: values["add-id"],
    dropId: values["drop-id"],
    out: values.out,
    dryRun: values["dry-run"] === true,
    bucket: values.bucket ?? DEFAULT_BUCKET,
    origin: values.origin ?? DEFAULT_ORIGIN,
  };
}

export async function run(options: CliOptions): Promise<AlgorithmsManifest> {
  const source: AlgorithmsManifest = options.fromFile !== undefined
    ? AlgorithmsManifestSchema.parse(readManifestFile(options.fromFile))
    : await fetchLiveManifest(options.origin);

  const addEntry = options.addFrom !== undefined && options.addId !== undefined ? readEntryFromFile(options.addFrom, options.addId) : undefined;

  const composed = composeManifest(source, { addEntry, dropId: options.dropId });

  const ids = composed.algorithms.map((a) => a.id);
  const body = JSON.stringify(composed);
  console.log(`publishAlgorithmsManifest: composed ${ids.length} entries [${ids.join(", ")}], ${body.length} bytes`);

  if (options.out !== undefined) {
    writeFileSync(options.out, JSON.stringify(composed, null, 2), "utf8");
    console.log(`publishAlgorithmsManifest: wrote ${options.out}`);
  }

  if (options.dryRun) {
    console.log("publishAlgorithmsManifest: --dry-run — nothing published.");
    return composed;
  }

  await putObject(options.bucket, ALGORITHMS_MANIFEST_KEY, body, {
    contentType: "application/json",
    cacheControl: "public, max-age=60",
  });
  console.log(`publishAlgorithmsManifest: published "${ALGORITHMS_MANIFEST_KEY}" to bucket "${options.bucket}" (${body.length} bytes).`);

  // A bad write here breaks the whole site silently, so read it back through the public origin.
  const readBack = await fetchLiveManifest(options.origin);
  if (!algorithmsMatch(composed.algorithms, readBack.algorithms)) {
    throw new ManifestReadBackMismatchError(composed.algorithms, readBack.algorithms);
  }
  console.log(
    `publishAlgorithmsManifest: read-back verified — ${readBack.algorithms.length} entries [${readBack.algorithms.map((a) => a.id).join(", ")}] match what was just published.`
  );
  return composed;
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  await run(options);
}

// Run `main()` only as the entry point.
const isEntryPoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main().catch((err) => {
    console.error("publishAlgorithmsManifest failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
