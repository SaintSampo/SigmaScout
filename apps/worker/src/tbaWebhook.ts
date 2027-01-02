/**
 * The TBA webhook entry.
 *
 * Protocol (from TBA's source): a JSON POST `{message_type, message_data}` with
 * `X-TBA-HMAC`, the lowercase hex HMAC SHA256 of the raw body bytes keyed with
 * the shared secret. `X-TBA-Checksum` is a deprecated SHA1, ignored.
 *
 * TBA waits at most 10 s, and a non 200 or timeout can get the webhook deleted,
 * so answer at once and run the tick in `ctx.waitUntil`. Cloudflare cancels
 * that work 30 s after the response.
 *
 * Never log or echo the body, the signature, the digest or the secret.
 *
 * Import only types from `scheduled.ts`: it imports this module by value.
 */
import { z } from "zod";
import type { RunTickDeps, TickResult } from "./scheduled.js";
import type { Env } from "./env.js";
import { reportTick } from "./tickLog.js";
import { markWebhookAccepted } from "./alerts.js";

export const TBA_WEBHOOK_PATH = "/tba-webhook";

/** 1 MiB, far above TBA's largest message. */
export const TBA_WEBHOOK_MAX_BODY_BYTES = 1_048_576;

/** Anything else never reaches `runTick`. */
export const TBA_EVENT_KEY_PATTERN = /^\d{4}[a-z0-9]+$/;

/** A webhook tick takes no new fold claim or lease after this, leaving at least 10 s of the 30 s cap. */
export const WEBHOOK_TICK_DEADLINE_MS = 20_000;

export interface TbaWebhookDeps {
  /** Passed in to avoid a value import of `scheduled.ts`. */
  readonly runTick: (env: Env, deps?: RunTickDeps) => Promise<TickResult>;
  /** Test only. */
  readonly now?: () => number;
}

const ACTED_ON_TYPES: ReadonlySet<string> = new Set(["match_score", "schedule_updated", "alliance_selection"]);

const EnvelopeSchema = z.object({ message_type: z.string(), message_data: z.unknown().optional() });
const VerificationDataSchema = z.object({ verification_key: z.string().min(1) });
const EventKeyDataSchema = z.object({ event_key: z.string().regex(TBA_EVENT_KEY_PATTERN) });

function textResponse(status: number, text: string, headers: Record<string, string> = {}): Response {
  return new Response(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8", ...headers } });
}

function jsonResponse(body: { readonly accepted: boolean }): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

function rejected(status: number, text: string, reason: "hmac" | "size" | "malformed" | "event_key"): Response {
  console.warn(JSON.stringify({ msg: "tba-webhook-rejected", reason }));
  return textResponse(status, text);
}

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** `crypto.subtle.timingSafeEqual` is Workers only and tests run in Node. */
function constantTimeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i]! ^ right[i]!;
  return diff === 0;
}

async function hmacSha256Hex(secret: string, body: ArrayBuffer): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", key, body));
}

/** Never throws. The checks run in order and the first that applies answers. */
export async function handleTbaWebhook(request: Request, env: Env, ctx: ExecutionContext, deps: TbaWebhookDeps): Promise<Response> {
  const now = deps.now ?? Date.now;
  const startedMs = now();

  if (new URL(request.url).pathname !== TBA_WEBHOOK_PATH) return textResponse(404, "Not found");
  if (request.method !== "POST") return textResponse(405, "Method not allowed", { Allow: "POST" });

  const secret = env.TBA_WEBHOOK_SECRET;
  if (secret === undefined || secret === "") {
    console.warn(JSON.stringify({ msg: "tba-webhook-secret-missing" }));
    return textResponse(503, "Webhook not configured");
  }

  // Check the declared length before reading and the real length after.
  const declaredLength = Number.parseInt(request.headers.get("Content-Length") ?? "", 10);
  if (Number.isFinite(declaredLength) && declaredLength > TBA_WEBHOOK_MAX_BODY_BYTES) return rejected(413, "Payload too large", "size");
  let body: ArrayBuffer;
  try {
    body = await request.arrayBuffer();
  } catch {
    return rejected(400, "Bad request", "malformed");
  }
  if (body.byteLength > TBA_WEBHOOK_MAX_BODY_BYTES) return rejected(413, "Payload too large", "size");

  const sent = request.headers.get("X-TBA-HMAC");
  if (sent === null) return rejected(401, "Unauthorized", "hmac");
  const expected = await hmacSha256Hex(secret, body);
  if (!constantTimeEqual(sent.trim().toLowerCase(), expected)) return rejected(401, "Unauthorized", "hmac");

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return rejected(400, "Bad request", "malformed");
  }
  const envelope = EnvelopeSchema.safeParse(parsedJson);
  if (!envelope.success) return rejected(400, "Bad request", "malformed");
  const messageType = envelope.data.message_type;

  if (messageType === "verification") {
    const data = VerificationDataSchema.safeParse(envelope.data.message_data);
    if (!data.success) return rejected(400, "Bad request", "malformed");
    // Not a secret: a one time activation key the operator reads from `wrangler tail`.
    console.log(JSON.stringify({ msg: "tba-webhook-verification", verificationKey: data.data.verification_key }));
    return jsonResponse({ accepted: false });
  }

  if (messageType === "ping") {
    console.log(JSON.stringify({ msg: "tba-webhook-ping" }));
    return jsonResponse({ accepted: false });
  }

  if (ACTED_ON_TYPES.has(messageType)) {
    const data = EventKeyDataSchema.safeParse(envelope.data.message_data);
    if (!data.success) return rejected(400, "Bad request", "event_key");
    const eventKey = data.data.event_key;
    console.log(JSON.stringify({ msg: "tba-webhook-accepted", messageType, eventKey }));
    const report = reportTick(
      deps.runTick(env, { onlyEventKeys: [eventKey], trigger: "webhook", deadlineMs: startedMs + WEBHOOK_TICK_DEADLINE_MS }),
      startedMs,
      { trigger: "webhook", eventKey },
      now
    );
    // The mark lets the alert pass tell a quiet day from webhooks that stopped arriving.
    ctx.waitUntil(Promise.all([report, markWebhookAccepted(env.DB, startedMs)]).then(() => undefined));
    return jsonResponse({ accepted: true });
  }

  console.log(JSON.stringify({ msg: "tba-webhook-ignored", messageType }));
  return jsonResponse({ accepted: false });
}
