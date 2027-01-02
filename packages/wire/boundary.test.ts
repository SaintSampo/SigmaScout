/**
 * `packages/wire` is the published file shapes and the logic the Worker and the browser share
 * with the publisher. It must run in both, so its source takes no Node built-in, nothing from
 * the offline `packages/harness`, and not the SQLite corpus.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const WIRE = dirname(fileURLToPath(import.meta.url));
const SPECIFIER = /\bfrom\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']/g;
const FORBIDDEN = /^node:|^better-sqlite3$|\/harness\/|\/ingest\/db\.js$|\/scripts\/|\/apps\//;

describe("packages/wire boundary", () => {
  it("imports nothing the Worker or the browser cannot run", () => {
    const files = readdirSync(WIRE).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
    expect(files.length).toBeGreaterThan(20);
    const violations = files.flatMap((name) =>
      [...readFileSync(join(WIRE, name), "utf8").matchAll(SPECIFIER)]
        .map((match) => match[1] ?? match[2]!)
        .filter((specifier) => FORBIDDEN.test(specifier))
        .map((specifier) => `${name}: ${specifier}`)
    );
    expect(violations).toEqual([]);
  });
});
