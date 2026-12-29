/**
 * Reader facing names for TBA district abbreviations. TBA renamed some (`in` to
 * `fin`, `tx` to `fit`, `mar` to `fma`, `nc` to `fnc`), so both spellings are
 * listed. New seasons can add keys; unknown ones show uppercased.
 */
const DISTRICT_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  ca: "FIRST California",
  fch: "FIRST Chesapeake",
  win: "FIRST WI",
  chs: "FIRST Chesapeake",
  fim: "FIRST MI",
  fin: "FIRST IN",
  in: "FIRST IN",
  fit: "FIRST TX",
  tx: "FIRST TX",
  fma: "FIRST Mid-Atlantic",
  mar: "FIRST Mid-Atlantic",
  fnc: "FIRST NC",
  nc: "FIRST NC",
  fsc: "FIRST SC",
  isr: "FIRST Israel",
  ne: "New England",
  ont: "Ontario",
  pch: "Peachtree",
  pnw: "Pacific Northwest",
};

/** Finds the district in `rows`, matching an old or new spelling. */
export function sameDistrictKey(districtKey: string, rows: readonly { districtKey: string; abbreviation: string }[]): string | undefined {
  const abbreviation = districtKey.slice(4);
  const match = rows.find((row) => row.abbreviation === abbreviation) ?? rows.find((row) => districtDisplayName(row.abbreviation) === districtDisplayName(abbreviation));
  return match?.districtKey;
}

export function districtDisplayName(districtKey: string): string {
  return DISTRICT_DISPLAY_NAMES[districtKey.toLowerCase()] ?? districtKey.toUpperCase();
}
