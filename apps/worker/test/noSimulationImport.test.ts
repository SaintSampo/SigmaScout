/**
 * The Worker must import no simulation code. The district simulation runs in
 * the browser and the offline bake, so a change to it never needs a Worker
 * deploy, and its weight stays out of the Worker bundle.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const WORKER_SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const IMPORTS_SIMULATION = /(from\s+|import\s*\(\s*)["'][^"']*\/(ledgerSimulation|districtBake)(\.js|\.ts)?["']/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sourceFiles(join(dir, entry.name)) : /\.ts$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [join(dir, entry.name)] : []
  );
}

describe("the Worker's imports", () => {
  it("reach no simulation module", () => {
    const files = sourceFiles(WORKER_SRC);
    expect(files.length).toBeGreaterThan(0);
    const offenders = files.filter((file) =>
      readFileSync(file, "utf8")
        .split(/\r?\n/)
        .some((line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && IMPORTS_SIMULATION.test(line))
    );
    expect(offenders).toEqual([]);
  });
});
