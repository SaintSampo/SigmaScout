/**
 * The replay rig's fixture Worker (`wrangler.fixture.toml`), never the production entry. It serves
 * the two TBA endpoints the tick calls from `fixtures/` in the `ARTIFACTS` bucket, with 304s through
 * R2's `onlyIf`. `scripts/replayRig.ts` writes the fixtures.
 *
 * Never log request headers: the request carries the real `X-TBA-Auth-Key`.
 */
export interface FixtureEnv {
  readonly ARTIFACTS: R2Bucket;
}

const FIXTURE_PREFIX = "fixtures";

function fixtureKey(eventKey: string, kind: "matches" | "detail"): string {
  return `${FIXTURE_PREFIX}/${eventKey}/${kind}.json`;
}

const EVENT_MATCHES_RE = /^\/event\/([^/]+)\/matches$/;
const EVENT_DETAIL_RE = /^\/event\/([^/]+)$/;

/** R2 throws on a quoted etag, and `If-None-Match` arrives quoted as TBA sends it, so strip the quotes. */
function stripEtagQuotes(etag: string): string {
  return etag.replace(/^"|"$/g, "");
}

async function serveFixture(env: FixtureEnv, key: string, ifNoneMatch: string | null): Promise<Response> {
  const object = await env.ARTIFACTS.get(key, ifNoneMatch ? { onlyIf: { etagDoesNotMatch: stripEtagQuotes(ifNoneMatch) } } : undefined);
  if (object === null) {
    return new Response("fixture not found", { status: 404 });
  }
  // A matching etag returns `body: null` at runtime, which the type does not show. Answer 304.
  const bodyPresent = (object as unknown as { body: unknown }).body != null;
  if (!bodyPresent) {
    return new Response(null, { status: 304, headers: { etag: object.httpEtag } });
  }
  const body = await object.text();
  return new Response(body, { status: 200, headers: { "content-type": "application/json", etag: object.httpEtag } });
}

export default {
  async fetch(request: Request, env: FixtureEnv): Promise<Response> {
    const url = new URL(request.url);
    const ifNoneMatch = request.headers.get("If-None-Match");

    const matchesMatch = EVENT_MATCHES_RE.exec(url.pathname);
    if (matchesMatch) {
      return serveFixture(env, fixtureKey(matchesMatch[1]!, "matches"), ifNoneMatch);
    }
    const detailMatch = EVENT_DETAIL_RE.exec(url.pathname);
    if (detailMatch) {
      return serveFixture(env, fixtureKey(detailMatch[1]!, "detail"), ifNoneMatch);
    }
    return new Response(`sigmascout-fixture-rig: unhandled path ${url.pathname}`, { status: 404 });
  },
} satisfies ExportedHandler<FixtureEnv>;
