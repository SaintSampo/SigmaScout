import { test } from "@playwright/test";
import { assertNoPagePan } from "./support/scrollRegions.js";

/**
 * No page on the site can be dragged sideways, at any width a project runs
 * this at. A wide table scrolls inside its own card; the page itself never
 * does. Every page and every tab is listed, so a new wide element on any of
 * them fails here.
 */
const EVENT = "/event/2026casnv?algorithm=spr&tab=";
const LOCKS = "/districts?district=2026pnw&tab=";

const ROUTES = [
  "/teams?year=2026&algorithm=spr",
  "/teams?year=2026&algorithm=opr",
  "/teams?year=2026&algorithm=spr&chart=bubble",
  "/events?year=2025",
  "/team/118?year=2024&algorithm=spr",
  "/team/254?year=2026&algorithm=spr&tab=history",
  `${EVENT}teams`,
  `${EVENT}quals`,
  `${EVENT}alliances`,
  `${EVENT}elims`,
  `${EVENT}simulation`,
  "/match/2026casnv_qm57?algorithm=spr",
  `${LOCKS}road-to-district-champs`,
  `${LOCKS}champ-locks`,
  "/methodology",
  "/methodology/compare",
  "/methodology/district-points",
];

for (const route of ROUTES) {
  test(`page does not pan horizontally: ${route}`, async ({ page }) => {
    await page.goto(route, { waitUntil: "networkidle" });
    // The Locks tabs and the simulation settle after their own runs land.
    await page.waitForTimeout(1500);
    await assertNoPagePan(page);
  });
}
