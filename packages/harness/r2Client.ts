/**
 * SigV4 signed R2 requests over native `fetch`. The secret key is used only in the signing chain and
 * is never logged or returned. Keys contain `+` and `@`, so paths are percent encoded once and the
 * signed path equals the requested one.
 *
 * Deletion is single key only. There is no bulk or prefix delete, and none may be added.
 */
import { createHash, createHmac } from "node:crypto";

const REGION = "auto";
const SERVICE = "s3";

interface R2Credentials {
  readonly accountId: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

/** Throws, never falls back, when a credential is missing. */
function credentialsFromEnv(): R2Credentials {
  const accountId = process.env["CLOUDFLARE_ACCOUNT_ID"];
  const accessKeyId = process.env["R2_ACCESS_KEY_ID"];
  const secretAccessKey = process.env["R2_SECRET_ACCESS_KEY"];
  if (!accountId || !accessKeyId || !secretAccessKey) {
    throw new Error(
      "r2Client: CLOUDFLARE_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY must all be set in the environment. Populate .env from .env.example."
    );
  }
  return { accountId, accessKeyId, secretAccessKey };
}

function sha256Hex(data: string): string {
  return createHash("sha256").update(data, "utf8").digest("hex");
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

/** `encodeURIComponent` plus `! ' ( ) *`, which SigV4 also needs encoded. */
function uriEncode(component: string): string {
  return encodeURIComponent(component).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

/** Encodes each path segment and rejoins with `/`. */
function encodePath(path: string): string {
  return path
    .split("/")
    .map((segment) => uriEncode(segment))
    .join("/");
}

interface SignedRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}

/** One query parameter, as an ordered `[name, value]` pair (unencoded). */
export type QueryParam = readonly [name: string, value: string];

/** The canonical query string: encoded and sorted. The URL carries this exact string. */
export function canonicalQueryString(params: readonly QueryParam[]): string {
  const encoded = params.map(([name, value]) => [uriEncode(name), uriEncode(value)] as const);
  encoded.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  return encoded.map(([name, value]) => `${name}=${value}`).join("&");
}

function signRequest(
  method: "PUT" | "GET" | "DELETE",
  credentials: R2Credentials,
  bucket: string,
  key: string | undefined,
  body: string | undefined,
  extraHeaders: Readonly<Record<string, string>>,
  query: readonly QueryParam[] = []
): SignedRequest {
  const host = `${credentials.accountId}.r2.cloudflarestorage.com`;
  const canonicalPath = encodePath(key === undefined ? `/${bucket}` : `/${bucket}/${key}`);
  const canonicalQuery = canonicalQueryString(query);
  const url = `https://${host}${canonicalPath}${canonicalQuery === "" ? "" : `?${canonicalQuery}`}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body ?? "");

  const headersToSign: Record<string, string> = {
    host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    ...extraHeaders,
  };

  const signedHeaderNames = Object.keys(headersToSign).sort();
  const canonicalHeaders = signedHeaderNames.map((name) => `${name}:${headersToSign[name]!.trim()}\n`).join("");
  const signedHeaders = signedHeaderNames.join(";");

  const canonicalRequest = [method, canonicalPath, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join("\n");

  const credentialScope = `${dateStamp}/${REGION}/${SERVICE}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, sha256Hex(canonicalRequest)].join("\n");

  const kDate = hmac(`AWS4${credentials.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, REGION);
  const kService = hmac(kRegion, SERVICE);
  const kSigning = hmac(kService, "aws4_request");
  const signature = hmac(kSigning, stringToSign).toString("hex");

  const authorization = `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  // `host` is signed but not passed to `fetch`, which sets it itself and may reject an override.
  const { host: _host, ...sendHeaders } = headersToSign;
  return {
    url,
    headers: { ...sendHeaders, Authorization: authorization },
  };
}

/**
 * A full publish makes tens of thousands of PUTs, so transient failures (5xx, 429, 408, network) are
 * retried. Other 4xx are permanent and would only burn Class A operations.
 */
const PUT_MAX_ATTEMPTS = 5;
const PUT_BASE_DELAY_MS = 250;

function isRetriableStatus(status: number): boolean {
  return status >= 500 || status === 429 || status === 408;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function backoffMs(attempt: number): number {
  return PUT_BASE_DELAY_MS * 2 ** (attempt - 1) + Math.floor(Math.random() * PUT_BASE_DELAY_MS);
}

/** Keeps the account id, which names the host, out of error messages. */
function redactAccount(message: string, credentials: R2Credentials): string {
  return credentials.accountId === "" ? message : message.split(credentials.accountId).join("<account>");
}

/**
 * The retry loop for delete, list and optional get, with a fresh signature per attempt. Messages never
 * include the URL, a header or a credential. `putObject` keeps its own loop because
 * r2ClientRetry.test.ts pins its error strings.
 */
async function sendWithRetry(
  op: string,
  label: string,
  credentials: R2Credentials,
  send: () => Promise<Response>,
  isSuccess: (status: number) => boolean
): Promise<Response> {
  for (let attempt = 1; ; attempt += 1) {
    let response: Response;
    try {
      response = await send();
    } catch (cause) {
      if (attempt >= PUT_MAX_ATTEMPTS) {
        throw new Error(
          redactAccount(`r2Client.${op}: ${label} failed after ${attempt} attempts: ${String(cause)}`, credentials)
        );
      }
      await delay(backoffMs(attempt));
      continue;
    }

    if (isSuccess(response.status)) return response;

    if (!isRetriableStatus(response.status) || attempt >= PUT_MAX_ATTEMPTS) {
      const suffix = attempt > 1 ? ` after ${attempt} attempts` : "";
      throw new Error(
        redactAccount(
          `r2Client.${op}: ${label} failed with status ${response.status} ${response.statusText}${suffix}`,
          credentials
        )
      );
    }

    await delay(backoffMs(attempt));
  }
}

/**
 * PUTs `body` to `{bucket}/{key}`, retrying transient failures. Each attempt re-signs, since SigV4
 * embeds the time.
 */
export async function putObject(
  bucket: string,
  key: string,
  body: string,
  options: { contentType: string; cacheControl: string }
): Promise<void> {
  const credentials = credentialsFromEnv();

  for (let attempt = 1; attempt <= PUT_MAX_ATTEMPTS; attempt += 1) {
    const signed = signRequest("PUT", credentials, bucket, key, body, {
      "content-type": options.contentType,
      "cache-control": options.cacheControl,
    });

    let response: Response;
    try {
      response = await fetch(signed.url, {
        method: "PUT",
        headers: signed.headers,
        body,
      });
    } catch (cause) {
      // Network failure (DNS, socket reset, TLS): transient.
      if (attempt === PUT_MAX_ATTEMPTS) {
        throw new Error(
          `r2Client.putObject: PUT "${key}" failed after ${attempt} attempts: ${String(cause)}`
        );
      }
      await delay(PUT_BASE_DELAY_MS * 2 ** (attempt - 1) + Math.floor(Math.random() * PUT_BASE_DELAY_MS));
      continue;
    }

    if (response.ok) return;

    if (!isRetriableStatus(response.status) || attempt === PUT_MAX_ATTEMPTS) {
      const suffix = attempt > 1 ? ` after ${attempt} attempts` : "";
      throw new Error(
        `r2Client.putObject: PUT "${key}" failed with status ${response.status} ${response.statusText}${suffix}`
      );
    }

    await delay(PUT_BASE_DELAY_MS * 2 ** (attempt - 1) + Math.floor(Math.random() * PUT_BASE_DELAY_MS));
  }
}

/** Signed GET for server side reads; the site reads through the public URL. Throws on non 2xx. */
export async function getObject(bucket: string, key: string): Promise<string> {
  const credentials = credentialsFromEnv();
  const signed = signRequest("GET", credentials, bucket, key, undefined, {});

  const response = await fetch(signed.url, {
    method: "GET",
    headers: signed.headers,
  });

  if (!response.ok) {
    throw new Error(`r2Client.getObject: GET "${key}" failed with status ${response.status} ${response.statusText}`);
  }
  return response.text();
}

/**
 * Like `getObject` but a 404 returns `null`, so a guard can tell "no object yet" from "the read
 * failed". Transient failures are retried first.
 */
export async function getObjectIfExists(bucket: string, key: string): Promise<string | null> {
  const credentials = credentialsFromEnv();
  const response = await sendWithRetry(
    "getObjectIfExists",
    `GET "${key}"`,
    credentials,
    () => {
      const signed = signRequest("GET", credentials, bucket, key, undefined, {});
      return fetch(signed.url, { method: "GET", headers: signed.headers });
    },
    (status) => (status >= 200 && status < 300) || status === 404
  );
  if (response.status === 404) {
    // Release the unread 404 body so the connection is free.
    await response.body?.cancel();
    return null;
  }
  return response.text();
}

/** Deletes one key, with retries. A 404 counts as success, as S3 delete is idempotent. */
export async function deleteObject(bucket: string, key: string): Promise<void> {
  const credentials = credentialsFromEnv();
  await sendWithRetry(
    "deleteObject",
    `DELETE "${key}"`,
    credentials,
    () => {
      const signed = signRequest("DELETE", credentials, bucket, key, undefined, {});
      return fetch(signed.url, { method: "DELETE", headers: signed.headers });
    },
    (status) => (status >= 200 && status < 300) || status === 404
  );
}

/** One listed object. */
export interface ListedObject {
  readonly key: string;
  readonly size: number;
  readonly lastModified: string;
}

export interface ParsedListPage {
  readonly objects: ListedObject[];
  readonly isTruncated: boolean;
  readonly nextContinuationToken?: string;
  readonly keyCount?: number;
}

const XML_NAMED_ENTITIES: Readonly<Record<string, string>> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };

/** Decodes XML entities in one pass, so `&amp;lt;` stays `&lt;`. Anything unknown throws. */
function decodeXmlText(text: string): string {
  return text.replace(/&([^;&\s]*)(;?)/g, (_match, name: string, semi: string) => {
    if (semi !== ";") throw new Error("r2Client.parseListObjectsV2Xml: bare '&' in XML text");
    let codePoint: number | undefined;
    if (/^#x[0-9a-fA-F]+$/.test(name)) codePoint = Number.parseInt(name.slice(2), 16);
    else if (/^#[0-9]+$/.test(name)) codePoint = Number.parseInt(name.slice(1), 10);
    if (codePoint !== undefined) {
      if (!Number.isFinite(codePoint) || codePoint > 0x10ffff) {
        throw new Error(`r2Client.parseListObjectsV2Xml: invalid character reference &${name};`);
      }
      return String.fromCodePoint(codePoint);
    }
    const named = XML_NAMED_ENTITIES[name];
    if (named === undefined) throw new Error(`r2Client.parseListObjectsV2Xml: unknown XML entity &${name};`);
    return named;
  });
}

/** Every `<tag>` text in document order. */
function allTagTexts(xml: string, tag: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g");
  for (let m = re.exec(xml); m !== null; m = re.exec(xml)) out.push(m[1]!);
  return out;
}

/** The single `<tag>` text: undefined when absent, a throw when repeated. */
function singleTagText(xml: string, tag: string, where: string): string | undefined {
  const texts = allTagTexts(xml, tag);
  if (texts.length > 1) {
    throw new Error(`r2Client.parseListObjectsV2Xml: ${where} has ${texts.length} <${tag}> elements, expected at most 1`);
  }
  return texts[0];
}

/**
 * Parses one ListObjectsV2 page with regexes and fails closed on anything unexpected, because a
 * listing that silently under reads would mislead a cleanup.
 */
export function parseListObjectsV2Xml(xml: string): ParsedListPage {
  if (!/<ListBucketResult[\s>]/.test(xml)) {
    throw new Error("r2Client.parseListObjectsV2Xml: response body has no ListBucketResult element");
  }

  // Read top level elements only from outside the Contents blocks.
  const contentsBlocks = allTagTexts(xml, "Contents");
  const openingCount = (xml.match(/<Contents>/g) ?? []).length;
  if (openingCount !== contentsBlocks.length) {
    throw new Error(
      `r2Client.parseListObjectsV2Xml: ${openingCount} <Contents> openings but ${contentsBlocks.length} complete blocks`
    );
  }
  const topLevel = xml.replace(/<Contents>[\s\S]*?<\/Contents>/g, "");

  const objects: ListedObject[] = contentsBlocks.map((block, index) => {
    const where = `Contents #${index + 1}`;
    const rawKey = singleTagText(block, "Key", where);
    if (rawKey === undefined || rawKey === "") throw new Error(`r2Client.parseListObjectsV2Xml: ${where} has no Key`);
    const rawSize = singleTagText(block, "Size", where)?.trim();
    if (rawSize === undefined || !/^\d+$/.test(rawSize)) {
      throw new Error(`r2Client.parseListObjectsV2Xml: ${where} has a missing or non-integer Size`);
    }
    const size = Number(rawSize);
    if (!Number.isSafeInteger(size)) throw new Error(`r2Client.parseListObjectsV2Xml: ${where} has an out-of-range Size`);
    const lastModified = singleTagText(block, "LastModified", where)?.trim();
    if (lastModified === undefined || lastModified === "" || Number.isNaN(Date.parse(lastModified))) {
      throw new Error(`r2Client.parseListObjectsV2Xml: ${where} has a missing or unparseable LastModified`);
    }
    return { key: decodeXmlText(rawKey), size, lastModified };
  });

  const rawTruncated = singleTagText(topLevel, "IsTruncated", "ListBucketResult")?.trim();
  if (rawTruncated !== "true" && rawTruncated !== "false") {
    throw new Error("r2Client.parseListObjectsV2Xml: IsTruncated is missing or not true/false");
  }
  const isTruncated = rawTruncated === "true";

  const rawNext = singleTagText(topLevel, "NextContinuationToken", "ListBucketResult");
  const nextContinuationToken = rawNext === undefined || rawNext === "" ? undefined : decodeXmlText(rawNext);
  if (isTruncated && nextContinuationToken === undefined) {
    throw new Error("r2Client.parseListObjectsV2Xml: IsTruncated is true but there is no NextContinuationToken");
  }

  const rawKeyCount = singleTagText(topLevel, "KeyCount", "ListBucketResult")?.trim();
  let keyCount: number | undefined;
  if (rawKeyCount !== undefined) {
    if (!/^\d+$/.test(rawKeyCount)) throw new Error("r2Client.parseListObjectsV2Xml: KeyCount is not an integer");
    keyCount = Number(rawKeyCount);
    if (keyCount !== objects.length) {
      throw new Error(
        `r2Client.parseListObjectsV2Xml: KeyCount ${keyCount} differs from the ${objects.length} parsed Contents`
      );
    }
  }

  return {
    objects,
    isTruncated,
    ...(nextContinuationToken === undefined ? {} : { nextContinuationToken }),
    ...(keyCount === undefined ? {} : { keyCount }),
  };
}

/** Infinite loop guard, far above a full listing. */
const LIST_MAX_PAGES = 5000;
const LIST_MAX_KEYS = "1000";

/**
 * Lists every object, following continuation tokens. Fails closed on a repeated token, a duplicate
 * key or an unreadable page. Error messages never include the URL or a credential.
 */
export async function listObjects(
  bucket: string,
  options: { prefix?: string; onPage?: (pagesSoFar: number, objectsSoFar: number) => void } = {}
): Promise<ListedObject[]> {
  const credentials = credentialsFromEnv();
  const prefix = options.prefix;
  const label = `LIST bucket "${bucket}" prefix "${prefix === undefined || prefix === "" ? "(whole bucket)" : prefix}"`;

  const objects: ListedObject[] = [];
  const seenKeys = new Set<string>();
  const seenTokens = new Set<string>();
  let token: string | undefined;

  for (let page = 1; ; page += 1) {
    if (page > LIST_MAX_PAGES) {
      throw new Error(`r2Client.listObjects: ${label} exceeded ${LIST_MAX_PAGES} pages; refusing to continue`);
    }
    const query: QueryParam[] = [
      ["list-type", "2"],
      ["max-keys", LIST_MAX_KEYS],
    ];
    if (prefix !== undefined && prefix !== "") query.push(["prefix", prefix]);
    if (token !== undefined) query.push(["continuation-token", token]);

    const response = await sendWithRetry(
      "listObjects",
      `${label} page ${page}`,
      credentials,
      () => {
        const signed = signRequest("GET", credentials, bucket, undefined, undefined, {}, query);
        return fetch(signed.url, { method: "GET", headers: signed.headers });
      },
      (status) => status >= 200 && status < 300
    );

    let parsed: ParsedListPage;
    try {
      parsed = parseListObjectsV2Xml(await response.text());
    } catch (err) {
      throw new Error(
        redactAccount(`r2Client.listObjects: ${label} page ${page}: ${err instanceof Error ? err.message : String(err)}`, credentials)
      );
    }

    for (const object of parsed.objects) {
      if (seenKeys.has(object.key)) {
        throw new Error(`r2Client.listObjects: ${label} page ${page} listed a duplicate key "${object.key}"`);
      }
      seenKeys.add(object.key);
      objects.push(object);
    }
    options.onPage?.(page, objects.length);

    if (!parsed.isTruncated) return objects;

    const next = parsed.nextContinuationToken!;
    if (seenTokens.has(next)) {
      throw new Error(`r2Client.listObjects: ${label} page ${page} repeated a continuation token; refusing to loop`);
    }
    seenTokens.add(next);
    token = next;
  }
}
