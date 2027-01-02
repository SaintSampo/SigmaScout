import { describe, expect, it } from "vitest";
import { CODE_ALGORITHMS, versionMismatches } from "./workerDeployGate.js";
import { PUBLISHED_ALGORITHM_IDS } from "../packages/wire/publishedAlgorithms.js";

describe("versionMismatches", () => {
  const live = [
    { id: "opr", version: "3.0.0+baseline" },
    { id: "spr", version: "13.0.0+frozen" },
  ];

  it("is empty when every id is at the live version", () => {
    expect(versionMismatches(live, live)).toEqual([]);
  });

  it("names a bumped version, an id the manifest lacks and an id the code lacks", () => {
    expect(versionMismatches([{ id: "opr", version: "3.0.0+baseline" }, { id: "spr", version: "14.0.0+frozen" }], live)).toEqual(["spr: code 14.0.0+frozen, live 13.0.0+frozen"]);
    expect(versionMismatches([...live, { id: "epa", version: "1.0.0" }], live)).toEqual(["epa: code 1.0.0, live absent"]);
    expect(versionMismatches([live[0]!], live)).toEqual(["spr: live 13.0.0+frozen, absent from the code"]);
  });

  it("checks every published algorithm", () => {
    expect(CODE_ALGORITHMS.map((entry) => entry.id).sort()).toEqual([...PUBLISHED_ALGORITHM_IDS].sort());
  });
});
