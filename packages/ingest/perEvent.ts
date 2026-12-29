/**
 * TBA can list an event and still 404 its matches. The season loop skips and
 * names it. Any other failure, or a 404 under `--event`, still throws.
 */

/** True for `tbaFetch`'s thrown non-OK error when the status was 404. */
export function isTbaNotFound(err: unknown): boolean {
  return err instanceof Error && /-> HTTP 404$/.test(err.message);
}

/** Runs `ingestOne` per event key, skipping 404s. Returns the skipped keys. */
export async function ingestEventsSkippingNotFound(
  eventKeys: readonly string[],
  ingestOne: (eventKey: string) => Promise<void>,
  log: (line: string) => void = console.log
): Promise<string[]> {
  const skipped: string[] = [];
  for (const eventKey of eventKeys) {
    try {
      await ingestOne(eventKey);
    } catch (err) {
      if (!isTbaNotFound(err)) throw err;
      log(`  ${eventKey}: ${(err as Error).message}, skipping`);
      skipped.push(eventKey);
    }
  }
  return skipped;
}
