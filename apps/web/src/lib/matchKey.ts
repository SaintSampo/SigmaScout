/**
 * Match keys are `{eventKey}_{suffix}`; event keys have no underscore. The
 * suffix is not parsed: the published row carries level and numbers, and the
 * event artifact says whether the match exists.
 */
import { isValidEventKey } from "./eventKey.js";

export class InvalidMatchKeyError extends Error {
  constructor(matchKey: string) {
    super(`eventKeyFromMatchKey: "${matchKey}" does not match the expected "{eventKey}_{suffix}" shape`);
    this.name = "InvalidMatchKeyError";
  }
}

function splitMatchKey(matchKey: string): { eventKeyPart: string; suffixPart: string } | undefined {
  const separatorIndex = matchKey.indexOf("_");
  if (separatorIndex === -1) return undefined;

  const eventKeyPart = matchKey.slice(0, separatorIndex);
  const suffixPart = matchKey.slice(separatorIndex + 1);
  if (suffixPart.length === 0) return undefined;
  if (!isValidEventKey(eventKeyPart)) return undefined;

  return { eventKeyPart, suffixPart };
}

export function isValidMatchKey(matchKey: string): boolean {
  return splitMatchKey(matchKey) !== undefined;
}

export function eventKeyFromMatchKey(matchKey: string): string {
  const split = splitMatchKey(matchKey);
  if (split === undefined) {
    throw new InvalidMatchKeyError(matchKey);
  }
  return split.eventKeyPart;
}
