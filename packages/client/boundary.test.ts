/**
 * `packages/client` is what the browser runs and the scripts replay. It must build for the
 * browser, so its source takes no Node built-in, and nothing outside the site may import the
 * site, or a measurement would pull React and the router in.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CLIENT = dirname(fileURLToPath(import.meta.url));
const REPO = join(CLIENT, "..", "..");
const SPECIFIER = /\bfrom\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']/g;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !entry.parentPath.includes("node_modules"))
    .map((entry) => join(entry.parentPath, entry.name));
}

function imports(file: string): string[] {
  return [...readFileSync(file, "utf8").matchAll(SPECIFIER)].map((match) => match[1] ?? match[2]!);
}

describe("packages/client boundary", () => {
  it("takes no Node built-in outside its tests and fixtures", () => {
    const files = sources(CLIENT).filter((file) => !/\.test\.ts$|TestFixtures\.ts$/.test(file));
    expect(files.length).toBeGreaterThan(20);
    expect(files.flatMap((file) => imports(file).filter((specifier) => specifier.startsWith("node:")).map((specifier) => `${file}: ${specifier}`))).toEqual([]);
  });

  it("nothing under packages or scripts imports the site", () => {
    const files = [...sources(join(REPO, "packages")), ...sources(join(REPO, "scripts"))];
    expect(files.flatMap((file) => imports(file).filter((specifier) => /(^|\/)apps\/web\//.test(specifier)).map((specifier) => `${file}: ${specifier}`))).toEqual([]);
  });
});
