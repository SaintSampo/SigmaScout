/**
 * Prints the How it works example as the site publishes it today, ready to paste into
 * `apps/web/src/components/methodology/howItWorksContent.ts`. Run it after an SPR version
 * change: the page quotes one real match, and its header links to that match's live page, so
 * the two must show the same numbers.
 *
 *   npx tsx scripts/refreshHowItWorksExample.ts [matchKey]
 */
import { artifactKey } from "../packages/wire/pageArtifacts.js";

const ORIGIN = "https://data.sigmascout.org";
const matchKey = process.argv[2] ?? "2026casnv_qm57";
const eventKey = matchKey.slice(0, matchKey.indexOf("_"));
const season = Number(matchKey.slice(0, 4));

async function get(key: string): Promise<any> {
  const response = await fetch(`${ORIGIN}/${key}`);
  if (!response.ok) throw new Error(`${key} returned ${response.status}`);
  return response.json();
}

const manifest = await get("v1/manifest/algorithms.json");
const version: string = manifest.algorithms.find((algorithm: { id: string }) => algorithm.id === "spr").version;
const event = await get(artifactKey({ page: "event", eventKey, algorithmId: "spr", version }));
const match = event.matches.find((row: { matchKey: string }) => row.matchKey === matchKey);
if (match === undefined) throw new Error(`${matchKey} is not a played match of ${eventKey}`);

const redRobots = [];
for (const teamKey of match.redTeams as string[]) {
  const team = await get(artifactKey({ page: "team", teamKey, year: season, algorithmId: "spr", version }));
  const at = team.metricHistory.findIndex((row: { matchKey: string }) => row.matchKey === matchKey);
  // The row before this match is the rating the team carried into it.
  const before = team.metricHistory[at - 1]?.metrics;
  if (before === undefined) throw new Error(`${teamKey} has no rating before ${matchKey}`);
  redRobots.push({ number: Number(teamKey.slice(3)), name: team.nickname, rating: before.total.value, sigma: before.sigma.value });
}
redRobots.sort((a, b) => b.rating - a.rating);

const side = (predicted: number, variance: number, actual: number) => ({ predicted, bandSd: Number(Math.sqrt(variance).toFixed(2)), actual });
console.log(`// SPR ${version}`);
console.log(
  JSON.stringify(
    {
      matchKey,
      season,
      redRobots,
      red: side(match.predictedRedScore, match.redMatchBandVariance, match.actualRedScore),
      blue: side(match.predictedBlueScore, match.blueMatchBandVariance, match.actualBlueScore),
      redWinChance: match.pRedWin,
    },
    null,
    2
  )
);
