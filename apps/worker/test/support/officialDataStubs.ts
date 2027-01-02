/**
 * The answer a tick test's TBA `fetch` stub gives to the two official data
 * endpoints the live event pass polls: `/event/{key}/rankings` and
 * `/event/{key}/alliances`.
 *
 * A stub that answered them with a 404 or a throw would make every fold tick log
 * a failure row and a warn line that has nothing to do with what the test is
 * about. Calling this first keeps those ticks quiet: a 200 whose body is a bare
 * `null` (TBA's real answer for an event with no ranking structure) and no ETag,
 * so the pass parses it, finds nothing to write and stores nothing.
 *
 * A test that exercises rankings or alliances serves its own records instead.
 */

/** The response shape the existing stubs return, structurally. */
export interface OfficialDataStubResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}

/** The quiet answer for a rankings or alliances URL, or `undefined` for any other URL. */
export function officialDataStubResponse(url: string): OfficialDataStubResponse | undefined {
  if (!/\/event\/[^/]+\/(rankings|alliances)$/.test(url)) return undefined;
  return { status: 200, ok: true, headers: { get: () => null }, json: async () => null };
}
