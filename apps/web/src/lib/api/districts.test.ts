import { afterEach, describe, expect, it, vi } from "vitest";
import { districtRosterKey } from "../../../../../packages/harness/pageArtifacts.js";
import { ArtifactFetchError, ArtifactValidationError } from "./errors.js";
import { districtRosterQueryOptions, fetchDistrictRosterArtifact } from "./districts.js";

function body(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    generation: "gen-1",
    computedAt: "2026-12-29T00:00:00.000Z",
    districtKey: "2027fim",
    year: 2027,
    abbreviation: "fim",
    displayName: "FIRST Michigan",
    dcmpSlots: 160,
    cmpSlots: null,
    ratingsSeason: 2026,
    events: [{ eventKey: "2027mimil", name: "FIM District Milford Event", startDate: "2027-03-04", week: 0, tier: "district" }],
    teams: [
      { teamKey: "frc33", teamNumber: 33, nickname: "Killer Bees", eventKeys: ["2027mimil"], ratings: { spr: { value: 412.3, spread: 20, tier: "legendary" } } },
      { teamKey: "frc9999", teamNumber: 9999, nickname: "New Team", eventKeys: [], ratings: {} },
    ],
    ...overrides,
  };
}

function respond(payload: unknown, status = 200) {
  global.fetch = vi.fn(() => Promise.resolve(new Response(JSON.stringify(payload), { status }))) as unknown as typeof fetch;
}

describe("fetchDistrictRosterArtifact", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("requests the key districtRosterKey builds and parses the body", async () => {
    respond(body());
    const parsed = await fetchDistrictRosterArtifact({ districtKey: "2027fim", year: 2027 });
    expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining(districtRosterKey("2027fim")));
    expect(parsed.teams).toHaveLength(2);
    expect(parsed.cmpSlots).toBeNull();
    expect(parsed.teams[1]!.ratings).toEqual({});
  });

  it("parses a file with no ratings season", async () => {
    const { ratingsSeason: _dropped, ...rest } = body();
    respond(rest);
    expect((await fetchDistrictRosterArtifact({ districtKey: "2027fim", year: 2027 })).ratingsSeason).toBeUndefined();
  });

  it("throws ArtifactFetchError with the status for a missing file", async () => {
    respond("", 404);
    const error = await fetchDistrictRosterArtifact({ districtKey: "2027fim", year: 2027 }).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ArtifactFetchError);
    expect((error as ArtifactFetchError).status).toBe(404);
  });

  it("throws ArtifactValidationError for a body that does not match the schema", async () => {
    respond(body({ teams: [{ teamKey: "frc33" }] }));
    await expect(fetchDistrictRosterArtifact({ districtKey: "2027fim", year: 2027 })).rejects.toBeInstanceOf(ArtifactValidationError);
  });

  it("keys the query by district, apart from the points file", () => {
    expect(districtRosterQueryOptions({ districtKey: "2027fim", year: 2027 }).queryKey).toEqual(["district-roster", "2027fim"]);
  });
});
