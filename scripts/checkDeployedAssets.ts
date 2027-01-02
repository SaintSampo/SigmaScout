/**
 * Post-deploy check: can a browser actually load the deployed web app?
 *
 * The Cloudflare edge can cache `index.html` under an `/assets/` URL for requests that
 * carry an `Origin` header only. Browsers send it (Vite emits `crossorigin`), plain curl
 * does not, so the site looks healthy while blank. See
 * `docs/records/pages-deploy-can-poison-asset-cache.md`.
 *
 * So every asset is requested twice, bare and shaped like a browser, and the check fails
 * when the two disagree or either is HTML. Read only, and it must keep needing no `.env`.
 *
 *   pnpm check:deployed-assets
 *   tsx scripts/checkDeployedAssets.ts [--base https://sigmascout.org] [--json]
 */
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

export const DEFAULT_BASE = "https://sigmascout.org";

/** Printed with a failure that a cache purge would fix. */
export const POISONED_CACHE_REMEDY =
  "REMEDY: Cloudflare dashboard -> Caching -> Configuration -> Purge Everything. " +
  "A single-file purge may NOT clear this: Cloudflare's own docs say a dashboard single-file purge does not " +
  "invalidate objects cached with header variants, and they name Origin among those headers.";

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; redirect?: "follow" | "manual" | "error" }) => Promise<Response>;

export type VariantLabel = "plain" | "origin";

export interface VariantResult {
  readonly label: VariantLabel;
  /** Null when the request never produced a response. */
  readonly status: number | null;
  readonly contentType: string | null;
  readonly cfCacheStatus: string | null;
  readonly age: string | null;
  readonly etag: string | null;
  /** Set when `fetch` itself threw (DNS, TLS, connection reset). */
  readonly networkError: string | null;
}

export interface AssetResult {
  readonly url: string;
  readonly plain: VariantResult;
  readonly origin: VariantResult;
  /** Empty means this asset is well. Every message names the URL. */
  readonly failures: readonly string[];
  /**
  /**
   * True when the failure is cache shaped (HTML under an asset URL, or the two variants
   * disagreeing). Only then is the purge remedy the right advice.
   */
  readonly poisoned: boolean;
}

export interface CheckReport {
  readonly base: string;
  readonly ok: boolean;
  /** The `GET <base>` the asset list came from. */
  readonly document: VariantResult;
  readonly assets: readonly AssetResult[];
  /** Failures of the check itself rather than of one asset (document unreachable, no assets referenced). */
  readonly documentFailures: readonly string[];
}

/** `text/html; charset=utf-8` -> `text/html`. Null stays null. */
export function mediaType(contentType: string | null): string | null {
  if (contentType === null) return null;
  const essence = contentType.split(";")[0]!.trim().toLowerCase();
  return essence === "" ? null : essence;
}

export type AssetKind = "script" | "style" | "other";

export function assetKind(url: string): AssetKind {
  const path = new URL(url).pathname.toLowerCase();
  if (path.endsWith(".js") || path.endsWith(".mjs")) return "script";
  if (path.endsWith(".css")) return "style";
  return "other";
}

/**
 * Every same-origin `/assets/` URL the document references, in order, without repeats.
 * All `src`/`href` attributes, so a new code split cannot drop out of coverage.
 * Cross origin references (R2) are skipped.
 */
export function extractAssetUrls(html: string, base: string): string[] {
  const baseOrigin = new URL(base).origin;
  const found: string[] = [];
  const seen = new Set<string>();
  const attr = /\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  for (const match of html.matchAll(attr)) {
    const raw = (match[1] ?? match[2] ?? "").trim();
    if (raw === "") continue;
    let resolved: URL;
    try {
      resolved = new URL(raw, base);
    } catch {
      continue;
    }
    if (resolved.origin !== baseOrigin) continue;
    if (!resolved.pathname.startsWith("/assets/")) continue;
    const url = resolved.toString();
    if (seen.has(url)) continue;
    seen.add(url);
    found.push(url);
  }
  return found;
}

function readVariant(label: VariantLabel, res: Response): VariantResult {
  return {
    label,
    status: res.status,
    contentType: res.headers.get("content-type"),
    cfCacheStatus: res.headers.get("cf-cache-status"),
    age: res.headers.get("age"),
    etag: res.headers.get("etag"),
    networkError: null,
  };
}

function variantError(label: VariantLabel, err: unknown): VariantResult {
  return { label, status: null, contentType: null, cfCacheStatus: null, age: null, etag: null, networkError: err instanceof Error ? err.message : String(err) };
}

/** A weak (`W/"..."`) or absent ETag proves nothing about identity, so it is never compared. */
function strongEtag(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed === "" || trimmed.startsWith("W/") ? null : trimmed;
}

function describe(variant: VariantResult): string {
  if (variant.networkError !== null) return `${variant.label}: request failed (${variant.networkError})`;
  const parts = [`HTTP ${String(variant.status)}`, `content-type=${variant.contentType ?? "(none)"}`, `cf-cache-status=${variant.cfCacheStatus ?? "(none)"}`, `Age=${variant.age ?? "(none)"}`];
  if (variant.etag !== null) parts.push(`ETag=${variant.etag}`);
  return `${variant.label}: ${parts.join(", ")}`;
}

/**
/** The verdict for one asset from its two fetched variants. */
export function judgeAsset(url: string, plain: VariantResult, origin: VariantResult): AssetResult {
  const failures: string[] = [];
  let poisoned = false;
  for (const variant of [plain, origin]) {
    if (variant.networkError !== null) {
      failures.push(`${url}: the ${variant.label} request failed: ${variant.networkError}`);
      continue;
    }
    if (variant.status !== 200) {
      failures.push(`${url}: the ${variant.label} request returned HTTP ${String(variant.status)}, expected 200 (${describe(variant)})`);
    }
    if (mediaType(variant.contentType) === "text/html") {
      poisoned = true;
      failures.push(
        `${url}: the ${variant.label} request was served content-type ${variant.contentType ?? "(none)"} — an asset URL serving HTML is the poisoned-cache failure that blanks the site (${describe(plain)} | ${describe(origin)})`
      );
    }
  }

  if (plain.networkError === null && origin.networkError === null) {
    const plainType = mediaType(plain.contentType);
    const originType = mediaType(origin.contentType);
    if (plainType !== originType) {
      poisoned = true;
      failures.push(`${url}: the two variants disagree on content-type — ${describe(plain)} | ${describe(origin)}`);
    }
    const plainTag = strongEtag(plain.etag);
    const originTag = strongEtag(origin.etag);
    if (plainTag !== null && originTag !== null && plainTag !== originTag) {
      poisoned = true;
      failures.push(`${url}: the two variants disagree on a strong ETag, so the edge holds two different objects for one URL — ${describe(plain)} | ${describe(origin)}`);
    }
  }

  return { url, plain, origin, failures, poisoned };
}

/** Every failure in the report, document-level first. Each message names its URL. */
export function failureMessages(report: CheckReport): string[] {
  return [...report.documentFailures, ...report.assets.flatMap((asset) => asset.failures)];
}

export function formatReport(report: CheckReport): string {
  const lines: string[] = [];
  if (report.ok) {
    lines.push(`PASS  ${report.base} — ${String(report.assets.length)} referenced asset(s), each served identically bare and with a browser-shaped Origin request.`);
    for (const asset of report.assets) {
      lines.push(`  ok  ${new URL(asset.url).pathname}  ${asset.plain.contentType ?? "(none)"}  [${describe(asset.plain)}] [${describe(asset.origin)}]`);
    }
    return lines.join("\n");
  }
  lines.push(`FAIL  ${report.base} — ${String(failureMessages(report).length)} problem(s) across ${String(report.assets.length)} referenced asset(s).`);
  for (const message of failureMessages(report)) lines.push(`  - ${message}`);
  if (report.assets.some((asset) => asset.poisoned)) {
    lines.push("");
    lines.push(POISONED_CACHE_REMEDY);
  }
  return lines.join("\n");
}

function browserHeaders(base: string, kind: AssetKind): Record<string, string> {
  const dest = kind === "script" ? "script" : kind === "style" ? "style" : "empty";
  return {
    Origin: new URL(base).origin,
    "Sec-Fetch-Dest": dest,
    "Sec-Fetch-Mode": "cors",
    "Sec-Fetch-Site": "same-origin",
    Accept: kind === "style" ? "text/css,*/*;q=0.1" : "*/*",
  };
}

/**
/**
 * GET, not HEAD, and no cache busting query: the cached object a browser gets is the
 * thing under test. The body is cancelled unread.
 */
async function fetchVariant(fetchImpl: FetchLike, url: string, label: VariantLabel, headers: Record<string, string>, onText?: (text: string) => void): Promise<VariantResult> {
  try {
    const res = await fetchImpl(url, { method: "GET", headers, redirect: "manual" });
    const variant = readVariant(label, res);
    try {
      if (onText !== undefined) onText(await res.text());
      else await res.body?.cancel();
    } catch {
      // Reading or cancelling the body is housekeeping; never let it change the verdict.
    }
    return variant;
  } catch (err: unknown) {
    return variantError(label, err);
  }
}

/**
 * The other `/assets/` files a script or stylesheet names: the page chunks it loads on demand,
 * the Workers it starts and the fonts it pulls. The document lists only the first script, so
 * without this a poisoned page chunk would pass the check and break one page for everyone.
 */
export function extractChunkUrls(text: string, base: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/["'`(](?:\.\/|\/?assets\/)([A-Za-z0-9_.$@~-]+\.(?:js|css|woff2?))["'`)]/g)) found.add(`${base}/assets/${match[1]!}`);
  return [...found];
}

export interface CheckOptions {
  readonly base?: string;
  readonly fetchImpl?: FetchLike;
}

export async function checkDeployedAssets(options: CheckOptions = {}): Promise<CheckReport> {
  const base = (options.base ?? DEFAULT_BASE).replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init as RequestInit));
  const documentFailures: string[] = [];

  let html = "";
  let document: VariantResult;
  try {
    const res = await fetchImpl(base, { method: "GET", headers: { Accept: "text/html,*/*;q=0.1", "Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Site": "none" } });
    document = readVariant("plain", res);
    html = await res.text();
  } catch (err: unknown) {
    document = variantError("plain", err);
    documentFailures.push(`${base}: the document request failed: ${document.networkError ?? "unknown error"}`);
    return { base, ok: false, document, assets: [], documentFailures };
  }

  if (document.status !== 200) {
    documentFailures.push(`${base}: the document returned HTTP ${String(document.status)}, expected 200 (${describe(document)})`);
  }
  if (mediaType(document.contentType) !== "text/html") {
    documentFailures.push(`${base}: the document was served content-type ${document.contentType ?? "(none)"}, expected text/html (${describe(document)})`);
  }

  const urls = extractAssetUrls(html, base);
  if (urls.length === 0) {
    // Never a vacuous pass: HTML that references no assets is itself a broken deploy.
    documentFailures.push(`${base}: the document references no same-origin /assets/ URL, so there is nothing to verify — a deployed SPA always references at least its module script`);
  }

  const assets: AssetResult[] = [];
  // A queue: each script and stylesheet adds the files it names in turn.
  const queue = [...urls];
  const queued = new Set(queue);
  while (queue.length > 0) {
    const url = queue.shift()!;
    const kind = assetKind(url);
    let text = "";
    const plain = await fetchVariant(fetchImpl, url, "plain", {}, kind === "other" ? undefined : (body) => (text = body));
    const origin = await fetchVariant(fetchImpl, url, "origin", browserHeaders(base, kind));
    assets.push(judgeAsset(url, plain, origin));
    for (const chunk of extractChunkUrls(text, base)) {
      if (queued.has(chunk)) continue;
      queued.add(chunk);
      queue.push(chunk);
    }
  }

  const ok = documentFailures.length === 0 && assets.every((asset) => asset.failures.length === 0);
  return { base, ok, document, assets, documentFailures };
}

export async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { base: { type: "string", default: DEFAULT_BASE }, json: { type: "boolean", default: false } }, strict: true });
  const report = await checkDeployedAssets({ base: values.base });
  console.log(values.json ? JSON.stringify(report, null, 2) : formatReport(report));
  return report.ok ? 0 : 1;
}

const isEntryPoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    }
  );
}
