import { expect, test, type Page } from "@playwright/test";
import { assertNoPagePan } from "./support/scrollRegions.js";

/**
 * What a phone gets. Below 768px no page shows a sideways table: teams,
 * events, matches, alliances and the Locks tabs are lists and cards. This
 * file states that for every page, plus the two pieces of phone chrome: the
 * bottom bar and the event page's one-row tab strip.
 *
 * It runs on phone projects only. The last block sets a tablet width itself
 * to check the other side of the line: from 768px the tables are back, each
 * scrolling inside its own card.
 */

const EVENT_KEY = "2026casnv";
const EVENT = `/event/${EVENT_KEY}?algorithm=spr&tab=`;
/** The longest published event name, 124 characters. */
const LONG_NAME_EVENT = "/event/2026vache?algorithm=spr";
const LONG_EVENT_NAME = "FCH District Chesapeake VA Event presented by Newport News Ship Yard / Hampton Roads Community Foundation (Norfolk Southern)";

async function open(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: "networkidle" });
}

test.describe("lists in place of tables", () => {
  test("Teams: a list of teams, each row a link to its team, sorted by the dropdown", async ({ page }) => {
    await open(page, "/teams?year=2026&algorithm=spr");
    const list = page.getByTestId("teams-phone-list");
    await expect(list).toBeVisible();
    await expect(page.getByTestId("teams-table-scroll")).toHaveCount(0);

    const rows = page.getByTestId("teams-phone-row");
    // One page of rows, not the whole season.
    await expect(rows).toHaveCount(50);
    expect(await rows.first().getAttribute("href")).toMatch(/^\/team\/\d+/);

    await page.getByTestId("teams-phone-sort").selectOption("winRate");
    await expect(page).toHaveURL(/sort=winRate/);
    await assertNoPagePan(page);
  });

  test("Events: a list of events with whole names", async ({ page }) => {
    await open(page, "/events?year=2026");
    const list = page.getByTestId("events-phone-list");
    await expect(list).toBeVisible();
    await expect(page.getByRole("table")).toHaveCount(0);
    expect(await list.getByRole("link").first().getAttribute("href")).toMatch(/^\/event\//);
  });

  test("Team page: the open event shows match cards, and the wide table stays hidden", async ({ page }) => {
    await open(page, "/team/254?year=2026&algorithm=spr");
    await expect(page.locator('[data-testid^="match-card-"]').first()).toBeVisible();
    for (const scroller of await page.locator('[data-testid^="match-table-scroll-"]').all()) {
      await expect(scroller).toBeHidden();
    }
  });

  for (const [tab, listSelector, tableTestId] of [
    ["teams", '[data-testid="teams-phone-list"]', "teams-table-scroll"],
    ["quals", '[data-testid^="match-card-"]', "quals-table-scroll"],
    ["alliances", '[data-testid="alliances-phone-list"]', "alliances-table-scroll"],
    ["elims", '[data-testid^="match-card-"]', "elims-table-scroll"],
  ] as const) {
    test(`Event page, ${tab} tab: a list, and no table`, async ({ page }) => {
      await open(page, `${EVENT}${tab}`);
      await expect(page.locator(listSelector).first()).toBeVisible();
      await expect(page.getByTestId(tableTestId)).toHaveCount(0);
    });
  }

  test("Match page: the match is a card", async ({ page }) => {
    await open(page, `/match/${EVENT_KEY}_qm57?algorithm=spr`);
    await expect(page.getByTestId(`match-card-${EVENT_KEY}_qm57`)).toBeVisible();
    await expect(page.getByTestId("match-table-scroll")).toHaveCount(0);
  });

  for (const tab of ["road-to-district-champs", "champ-locks"] as const) {
    test(`Locks, ${tab}: a list of teams, each opening its own small table of points`, async ({ page }) => {
      test.setTimeout(90_000);
      await open(page, `/districts?district=2026pnw&tab=${tab}`);
      const list = page.getByTestId("ledger-list");
      await expect(list).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole("table")).toHaveCount(0);

      // Each team is one row with its status beside its name. A tap opens its small table of points.
      const firstRow = page.getByTestId("ledger-list-row").first();
      await expect(firstRow).toBeVisible();
      await expect(firstRow.locator(".lock-status-chip")).toBeVisible();
      await expect(list.getByText("Qual", { exact: true })).toHaveCount(0);
      await firstRow.getByTestId("ledger-list-toggle").click();
      await expect(firstRow.getByText("Qual", { exact: true })).toBeVisible();
      await assertNoPagePan(page);
    });
  }
});

test.describe("phone chrome", () => {
  test("the bottom bar holds the four sections and marks the one a detail page belongs to", async ({ page }) => {
    await open(page, "/team/254?year=2026&algorithm=spr");
    const nav = page.getByRole("navigation", { name: "Primary" });
    await expect(nav).toHaveCount(1);
    await expect(nav.getByRole("link")).toHaveText(["Teams", "Events", "Locks", "How it works"]);
    await expect(nav.getByRole("link", { name: "Teams" })).toHaveAttribute("aria-current", "page");

    await open(page, `${EVENT}teams`);
    await expect(page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Events" })).toHaveAttribute("aria-current", "page");
  });

  test("the event tabs are one row, and a link to the last tab opens with it in view", async ({ page }) => {
    await open(page, `${EVENT}simulation`);
    const tabs = page.getByRole("tab");
    await expect(tabs).toHaveText(["Teams", "Qualifications", "Alliances", "Playoffs", "Simulation"]);

    const tops = await tabs.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
    expect(new Set(tops).size, `the tabs sit at tops ${tops.join(", ")}: they wrapped onto more than one row`).toBe(1);

    const box = await page.getByRole("tab", { name: "Simulation" }).boundingBox();
    const width = page.viewportSize()?.width ?? 0;
    if (box === null) throw new Error("the Simulation tab has no bounding box");
    expect(box.x, "the open tab starts off the left edge").toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, "the open tab runs off the right edge").toBeLessThanOrEqual(width + 1);
    await assertNoPagePan(page);
  });

  test("the longest event name shows whole: it wraps and is never cut short", async ({ page }) => {
    expect(LONG_EVENT_NAME.length).toBe(124);
    await open(page, LONG_NAME_EVENT);
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toHaveText(LONG_EVENT_NAME);
    const { scrollWidth, clientWidth, overflow } = await heading.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, overflow: getComputedStyle(el).textOverflow }));
    expect(scrollWidth, "the heading is wider than its own box, so part of the name is out of sight").toBeLessThanOrEqual(clientWidth + 1);
    expect(overflow).not.toBe("ellipsis");
    await expect(page.getByRole("link", { name: "The Blue Alliance" })).toBeInViewport();
    await assertNoPagePan(page);
  });
});

test.describe("from 768px the tables are back", () => {
  test.use({ viewport: { width: 820, height: 1000 } });

  for (const [name, url, testId] of [
    ["Teams", "/teams?year=2026&algorithm=spr", "teams-table-scroll"],
    ["event Teams", `${EVENT}teams`, "teams-table-scroll"],
    ["event Qualifications", `${EVENT}quals`, "quals-table-scroll"],
    ["event Alliances", `${EVENT}alliances`, "alliances-table-scroll"],
    ["event Playoffs", `${EVENT}elims`, "elims-table-scroll"],
  ] as const) {
    test(`${name}: the table scrolls inside its own card and a vertical swipe on it still moves the page`, async ({ page }) => {
      await open(page, url);
      const scroller = page.getByTestId(testId);
      await expect(scroller).toBeVisible();
      await expect(scroller.getByRole("table")).toBeVisible();
      // `pan-x` alone would swallow every vertical swipe that starts on the table.
      const touchAction = await scroller.evaluate((el) => getComputedStyle(el).touchAction);
      expect(touchAction === "auto" || touchAction === "manipulation" || touchAction.includes("pan-y"), `touch-action is "${touchAction}", which blocks vertical swipes`).toBe(true);
      await assertNoPagePan(page);
    });
  }
});
