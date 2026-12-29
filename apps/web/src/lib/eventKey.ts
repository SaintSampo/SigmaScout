/**
 * The web app's event key helpers. The pattern lives in core's `keys.ts` so the
 * Worker shares it.
 */
export { EVENT_KEY_PATTERN } from "../../../../packages/core/districts/keys.js";
import { EVENT_KEY_PATTERN } from "../../../../packages/core/districts/keys.js";

export function isValidEventKey(value: string): boolean {
  return EVENT_KEY_PATTERN.test(value);
}

export class InvalidEventKeyError extends Error {
  constructor(eventKey: string) {
    super(`seasonFromEventKey: "${eventKey}" does not match the expected "{4-digit-year}{code}" shape`);
    this.name = "InvalidEventKeyError";
  }
}

/** The season from the key's first four digits. This, not `?year=`, is the event page's season. */
export function seasonFromEventKey(eventKey: string): number {
  if (!isValidEventKey(eventKey)) {
    throw new InvalidEventKeyError(eventKey);
  }
  return Number.parseInt(eventKey.slice(0, 4), 10);
}

/**
 * The same event code in another season. A code is a TBA convention, not a
 * guaranteed identity; the destination page's header lets the reader check.
 */
export function eventKeyForSeason(eventKey: string, season: number): string {
  if (!isValidEventKey(eventKey)) {
    throw new InvalidEventKeyError(eventKey);
  }
  return `${season}${eventKey.slice(4)}`;
}
