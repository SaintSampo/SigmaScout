import { test, expect } from "@playwright/test";
import { assertNoPagePan } from "./support/scrollRegions.js";

/**
 * The District Locks tab, at 1440x900 and at 390px.
 *
 * Runs against the deployed origin only (`desktop` and `phone-390`), after a
 * deploy and a republish: it checks the deployed page reading the district
 * artifact from R2. Selectors are copied from shipped source, not imported.
 *
 * The target district is finished, so the pinned counts are stable. A failure
 * on one means the published verdicts moved: triage it, never soften the number.
 */

/** The finished district this spec targets. */
const DISTRICT_KEY = "2026pnw";
const SEASON = 2026;

/** `teamCount` in this district's row of `districts-index-2026.json`. */
const ROSTER_SIZE = 126;

/** `dcmpSlots` in the same row. */
const DCMP_SLOTS = 50;

/**
 * `locked` plus `lockedAward` teams: the Locked count includes both. On a
 * finished district `PREQUALIFIED_COUNT + LOCKED_COUNT` equals `DCMP_SLOTS`.
 */
const LOCKED_COUNT = 50;

const PREQUALIFIED_COUNT = 0;

/** Out on the Live view, which shows the championship field once it has started. */
const LOCKED_OUT_COUNT = 76;

/** A district whose Live view shows Declined teams. */
const DECLINED_DISTRICT_KEY = "2026ne";
const DECLINED_DISTRICT_LOCKED = 100;
const DECLINED_DISTRICT_DECLINED = 8;
const DECLINED_DISTRICT_LOCKED_OUT = 92;

/** Test ids, copied by hand from shipped source (an e2e spec does not import app source). */
const TEST_IDS = {
  ledgerPanel: "road-to-district-champs-panel",
  champPanel: "champ-locks-panel",
  ledgerTab: "district-ledger-tab",
  controls: "district-ledger-controls",
  /** The milestone picker's root. */
  rewind: "district-ledger-rewind",
  /** The picker's Event row: one button per event, each carrying `data-event`. */
  pickerEvent: "locks-picker-event",
  pickerSeasonStart: "locks-picker-season-start",
  pickerLive: "locks-picker-live",
  pickerPrev: "locks-picker-prev",
  pickerNext: "locks-picker-next",
  /** The text beside the arrows naming the next stop. */
  pickerNextText: "locks-picker-next-text",
  /** The find box and group filter, shared by both tabs. */
  toolbar: "locks-toolbar",
  /** The three counts and the line, above the table. */
  stats: "locks-stats",
  /** Teams locked into one of the district's own places. */
  countLocked: "locks-count-locked",
  /** One table row; carries `data-team`. */
  row: "district-ledger-row",
  /** Scrolls with the table (not pinned). */
  teamCell: "district-ledger-team-cell",
  statusCell: "district-ledger-status-cell",
  grandTotal: "district-ledger-grand-total",
  champLedgerTab: "champ-ledger-tab",
  champControls: "district-ledger-controls",
  /** Two per team; carries `data-team` and `data-row`. */
  champRow: "champ-ledger-row",
  /** The controls card's stat line, shared by both tabs. */
  statLine: "district-ledger-stat-line",
} as const;

/** The cutoff's four labels, copied from `DISTRICT_LEDGER_CUTOFF_LABELS`. The stat line prints exactly one. */
const CUTOFF_LABELS = {
  predicted: "Predicted cutoff",
  predictedDistrictOnly: "Predicted cutoff (district only)",
  settled: "Cutoff",
  capacityUnknown: "Capacity not published",
} as const;

/**
 * Wording that must not render on either tab. Assembled from parts so a repo
 * wide search for the phrase stays clean.
 */
const RETIRED_CUTOFF_WORDING = ["Today", String.fromCharCode(0x27), "s line"].join("");

/** The `data-status` of a team that earned a place and is not in the field. It counts with the teams that are out. */
const DECLINED_STATUS = "declined";

/** An old first tab id that shared links may still carry. */
const PRE_RENAME_TAB_ID = "district-locks";

const REWIND_PARAM = "at";

/** Must never render on this tab. */
const PLUS_MINUS = "±";

function districtUrl(tab?: string, districtKey: string = DISTRICT_KEY): string {
  const base = `/districts?year=${SEASON}&district=${districtKey}`;
  return tab === undefined ? base : `${base}&tab=${tab}`;
}

// The region that scrolls sideways is the wrapper around the table, not the data card.
const LEDGER_SCROLL_REGION = `[data-testid="${TEST_IDS.ledgerTab}"] div.overflow-x-auto:has(> table)`;

type GroupLabel = "All" | "Locked" | "Still open" | "Out";

/** One of the toolbar's four choices. */
function groupChoice(page: import("@playwright/test").Page, label: GroupLabel) {
  return page.getByTestId(TEST_IDS.toolbar).getByRole("radio", { name: new RegExp(`^${label} `) });
}

/** Reads a group's count out of its choice, whose text is `"{label} {count}"`. */
async function groupCount(page: import("@playwright/test").Page, label: GroupLabel): Promise<number> {
  const text = (await groupChoice(page, label).innerText()).trim();
  const match = /([\d,]+)\s*$/.exec(text);
  if (match === null) throw new Error(`the ${label} choice's text "${text}" carries no trailing count`);
  return Number(match[1]!.replace(/,/g, ""));
}

/** Opens every folded group, so every team's row is on the page. */
async function showEveryTeam(page: import("@playwright/test").Page): Promise<void> {
  const more = page.locator('[data-testid^="ledger-more-"]');
  for (let pass = 0; pass < 20 && (await more.count()) > 0; pass++) await more.first().click();
}

/** The event the picker is on. */
async function pickedEvent(page: import("@playwright/test").Page): Promise<string | null> {
  return page.getByTestId(TEST_IDS.pickerEvent).locator('[aria-pressed="true"]').getAttribute("data-event", { timeout: 1_000 }).catch(() => null);
}

test.describe("District Locks, 1440x900", () => {
  test("the default panel renders the ledger, and the three groups account for the whole roster", async ({ page }, testInfo) => {
    // A large roster, and the page polls.
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    // No `?tab=`: this tab is the default.
    await page.goto(districtUrl());
    await expect(page.getByTestId(TEST_IDS.ledgerPanel)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.ledgerTab)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.controls)).toBeVisible();

    const rows = page.getByTestId(TEST_IDS.row);
    await expect(rows.first()).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.stats)).toBeVisible();

    // Locked teams lead the table, and a long group folds behind "Show more".
    await expect(rows.first()).toHaveAttribute("data-group", "locked");
    await expect(page.getByTestId("ledger-more-locked")).toBeVisible();
    await expect(page.getByTestId("ledger-more-out")).toBeVisible();

    // The Live view of a finished district shows the championship field: nobody is still open.
    const counts = { all: await groupCount(page, "All"), locked: await groupCount(page, "Locked"), open: await groupCount(page, "Still open"), out: await groupCount(page, "Out") };
    // eslint-disable-next-line no-console -- printed so a failed pin names what the page read.
    console.log(`[districts-ledger] group counts: ${JSON.stringify(counts)}`);

    // A failed pin below means the published verdicts moved. Triage it.
    expect(counts.all, "the three groups must account for the whole district roster").toBe(ROSTER_SIZE);
    expect(counts.locked + counts.open + counts.out).toBe(ROSTER_SIZE);
    expect(counts.locked, "locked, which includes prequalified teams and the lockedAward variant").toBe(PREQUALIFIED_COUNT + LOCKED_COUNT);
    expect(counts.open, "nobody is still open on the Live view of a finished district").toBe(0);
    expect(counts.out, "out on the Live view, which shows the District Championship field").toBe(LOCKED_OUT_COUNT);
    // The big number counts the district's own places: on a finished district every one is taken.
    await expect(page.getByTestId(TEST_IDS.countLocked)).toHaveText(String(LOCKED_COUNT));
    expect(PREQUALIFIED_COUNT + LOCKED_COUNT, "prequalified plus locked must equal the district championship slot count").toBe(DCMP_SLOTS);

    // Unfolded, the table holds one Team cell, one Status cell and one Season total cell per team.
    await showEveryTeam(page);
    await expect(page.getByTestId(TEST_IDS.teamCell)).toHaveCount(ROSTER_SIZE);
    await expect(page.getByTestId(TEST_IDS.statusCell)).toHaveCount(ROSTER_SIZE);
    await expect(page.getByTestId(TEST_IDS.grandTotal)).toHaveCount(ROSTER_SIZE);

    // The filter shows one group at a time.
    await groupChoice(page, "Out").click();
    await expect(rows.first()).toHaveAttribute("data-group", "out");
    await expect(page.locator(`[data-testid="${TEST_IDS.row}"][data-group="locked"]`)).toHaveCount(0);
    await groupChoice(page, "All").click();
    await expect(rows.first()).toHaveAttribute("data-group", "locked");

    // The district is finished, so the cutoff is settled: no tilde, no range.
    const districtStatLine = page.getByTestId(TEST_IDS.statLine);
    await expect(districtStatLine).toBeVisible();
    const districtStatText = (await districtStatLine.innerText()).trim();
    // eslint-disable-next-line no-console -- printed so the measured figure can be recorded.
    console.log(`[districts-ledger] district stat line: ${districtStatText}`);
    expect(
      Object.values(CUTOFF_LABELS).some((label) => districtStatText.includes(label)),
      `the District Locks stat line "${districtStatText}" must carry one of the cutoff labels`
    ).toBe(true);
    expect(districtStatText, "a finished district's cutoff is settled, so it carries no tilde").not.toContain("~");
    expect(await page.locator("body").innerText()).not.toContain(RETIRED_CUTOFF_WORDING);

    // Never a plus minus anywhere inside the table's scroll region.
    const regionText = await page.locator(LEDGER_SCROLL_REGION).innerText();
    expect(regionText, "the ledger's scroll region must never print a plus minus sign").not.toContain(PLUS_MINUS);

    const shotPath = testInfo.outputPath("districts-ledger-1440x900.png");
    await page.screenshot({ path: shotPath, fullPage: true });
    // eslint-disable-next-line no-console -- the path is printed so a human can look at the image.
    console.log(`[districts-ledger] desktop screenshot: ${shotPath}`);
  });

  test("the milestone picker walks the district's timeline and its position is shareable", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(districtUrl());
    const picker = page.getByTestId(TEST_IDS.rewind);
    await expect(picker).toBeVisible();
    // There is no range input.
    await expect(picker.locator("input[type=range]")).toHaveCount(0);
    // Exactly thirteen stops per event.
    const stops = picker.locator("[data-milestone]");
    await expect(stops).toHaveCount(13);
    const pressedStops = picker.locator('[data-milestone][aria-pressed="true"]');

    // At the district URL the page is live.
    await expect(page.getByTestId(TEST_IDS.pickerLive)).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId(TEST_IDS.pickerNextText)).toHaveText("This is live");

    // One step back from Live lands on the district's latest milestone.
    await page.getByTestId(TEST_IDS.pickerPrev).click();
    await expect
      .poll(() => new URL(page.url()).searchParams.get(REWIND_PARAM), {
        message: `stepping back must write ?${REWIND_PARAM}= into the URL`,
      })
      .not.toBeNull();
    await expect(pressedStops).toHaveCount(1);
    await expect(page.getByTestId(TEST_IDS.pickerLive)).toHaveAttribute("aria-pressed", "false");

    // And one more.
    const firstAt = new URL(page.url()).searchParams.get(REWIND_PARAM);
    await page.getByTestId(TEST_IDS.pickerPrev).click();
    await expect.poll(() => new URL(page.url()).searchParams.get(REWIND_PARAM)).not.toBe(firstAt);
    await expect(pressedStops).toHaveCount(1);
    const sharedUrl = page.url();
    const pressedKey = await pressedStops.getAttribute("data-milestone");
    const eventKey = String(await pickedEvent(page));
    // eslint-disable-next-line no-console -- printed so a failed reload names what it expected.
    console.log(`[districts-ledger] shared milestone: ${String(pressedKey)} of ${eventKey} (${sharedUrl})`);

    // The rewind loads the started events' artifacts first, so this polls.
    await page.goto(sharedUrl);
    await expect
      .poll(
        async () => {
          const key = await page.getByTestId(TEST_IDS.rewind).locator('[data-milestone][aria-pressed="true"]').getAttribute("data-milestone", { timeout: 1_000 }).catch(() => null);
          const value = await pickedEvent(page);
          return `${String(key)} of ${String(value)}`;
        },
        { message: "a shared milestone link must reopen on the same event and the same stop", timeout: 30_000 },
      )
      .toBe(`${String(pressedKey)} of ${eventKey}`);
    await expect(page.getByTestId(TEST_IDS.pickerLive)).toHaveAttribute("aria-pressed", "false");

    // A race is open again here, so the line is a prediction: a range and a
    // warning. The runs land after the rows, so this waits out "pending".
    const rewoundStatLine = page.getByTestId(TEST_IDS.statLine);
    await expect
      .poll(async () => (await rewoundStatLine.innerText()).trim(), {
        message: "the rewound stat line must leave pending: a figure, a settled cutoff, or not available with its reason",
        timeout: 60_000,
      })
      .not.toContain("pending");
    const rewoundStat = (await rewoundStatLine.innerText()).trim();
    // eslint-disable-next-line no-console -- printed so a failure names the stat line it read.
    console.log(`[districts-ledger] rewound stat line: ${rewoundStat}`);
    const range = /(\d+) to (\d+) points/.exec(rewoundStat);
    if (range !== null) {
      expect(Number(range[1]), `the line's range is upside down: "${rewoundStat}"`).toBeLessThanOrEqual(Number(range[2]));
      expect(rewoundStat, "a predicted cutoff always carries its warning").toContain("The cutoff can move. Only Locked is a guarantee.");
      expect(rewoundStat, "a range prints with no single figure beside it").not.toContain("~");
    }
    // A refused run prints no figure at all, never a figure beside its refusal.
    expect(/~\d|\d+ to \d+ points/.test(rewoundStat) && rewoundStat.includes("not available"), `a figure printed beside a refusal: "${rewoundStat}"`).toBe(false);
  });

  test("Season start reads nobody Locked and nobody Locked out", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(districtUrl());
    await expect(page.getByTestId(TEST_IDS.ledgerTab)).toBeVisible();
    await page.getByTestId(TEST_IDS.pickerSeasonStart).click();
    await expect
      .poll(() => new URL(page.url()).searchParams.get(REWIND_PARAM), {
        message: `pressing Season start must write ?${REWIND_PARAM}= into the URL`,
      })
      .not.toBeNull();
    await expect(page.getByTestId(TEST_IDS.pickerSeasonStart)).toHaveAttribute("aria-pressed", "true");

    const message =
      "the shipped floor read 2 Locked here on the committed fixture because it counted District Championship points; a failure is a finding to triage against the artifact, never a number to soften";
    await expect.poll(() => groupCount(page, "Locked"), { message: `Locked at Season start: ${message}`, timeout: 30_000 }).toBe(0);
    await expect.poll(() => groupCount(page, "Out"), { message: `Out at Season start: ${message}`, timeout: 30_000 }).toBe(0);
    await expect(page.getByTestId(TEST_IDS.countLocked)).toHaveText("0");
    await showEveryTeam(page);
    await expect(
      page.locator(`[data-testid="${TEST_IDS.statusCell}"][data-status="${DECLINED_STATUS}"]`),
      "a rewound view never shows the District Championship field, so no team reads Declined"
    ).toHaveCount(0);
  });

  test("the Live view of a district where some team declined its place shows Declined", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(districtUrl(undefined, DECLINED_DISTRICT_KEY));
    await expect(page.getByTestId(TEST_IDS.ledgerTab)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.pickerLive)).toHaveAttribute("aria-pressed", "true");

    const message = "Locked equal to the slot count is the check that the overlay finds the real field";
    await expect
      .poll(() => groupCount(page, "Locked"), { message: `${DECLINED_DISTRICT_KEY} Locked at Live: ${message}`, timeout: 30_000 })
      .toBe(DECLINED_DISTRICT_LOCKED);
    // A team that declined is out, so it is counted and listed with the teams that are out.
    expect(await groupCount(page, "Out"), `${DECLINED_DISTRICT_KEY} Out at Live: ${message}`).toBe(DECLINED_DISTRICT_LOCKED_OUT + DECLINED_DISTRICT_DECLINED);
    await groupChoice(page, "Out").click();
    await showEveryTeam(page);
    const declined = page.locator(`[data-testid="${TEST_IDS.statusCell}"][data-status="${DECLINED_STATUS}"]`);
    await expect(declined, `${DECLINED_DISTRICT_KEY} Declined at Live: ${message}`).toHaveCount(DECLINED_DISTRICT_DECLINED);
    await expect(declined.first()).toHaveText("Declined");
  });

  test("a pre rename tab id still lands on the District Locks panel", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    // An unknown tab id falls back to the default, which is this tab.
    await page.goto(districtUrl(PRE_RENAME_TAB_ID));
    await expect(page.getByTestId(TEST_IDS.ledgerPanel)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.ledgerTab)).toBeVisible();
    // The inactive panel stays mounted, so assert hidden, not absent.
    await expect(page.getByTestId(TEST_IDS.champPanel)).toBeHidden();
  });

  test("the Champ Locks panel renders the two row ledger, so the replacement is provably scoped", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(districtUrl("champ-locks"));
    // Assert the champ tier's own test ids, so the spec cannot pass by absence.
    await expect(page.getByTestId(TEST_IDS.champPanel)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.champLedgerTab)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.champControls)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.toolbar)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.stats)).toBeVisible();
    // TWO rows per team, so a count of one would mean the fold collapsed.
    const rows = page.getByTestId(TEST_IDS.champRow);
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeGreaterThan(1);

    // Any of the four labels passes, so a rerun mid season does not fail.
    const statLine = page.getByTestId(TEST_IDS.statLine);
    await expect(statLine).toBeVisible();
    const champStat = (await statLine.innerText()).trim();
    expect(
      Object.values(CUTOFF_LABELS).some((label) => champStat.includes(label)),
      `the Champ Locks stat line "${champStat}" must carry one of the cutoff labels`
    ).toBe(true);
    expect(await page.locator("body").innerText()).not.toContain(RETIRED_CUTOFF_WORDING);
  });
});

test.describe("District Locks, 390px", () => {
  test("a phone gets the list in place of the table, and the page never pans", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    // Both deployed projects run this file, so set the viewport here.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(districtUrl());
    await expect(page.getByTestId(TEST_IDS.ledgerPanel)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.ledgerTab)).toBeVisible();

    // A phone gets the list, not the table.
    const list = page.getByTestId("ledger-list");
    await expect(list).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.row)).toHaveCount(0);
    // A finished district: the first ten locked teams, the rest behind "Show more", and the out teams folded away.
    const rows = page.getByTestId("ledger-list-row");
    await expect(rows).toHaveCount(10);
    await expect(list.getByRole("button", { name: /locked teams/ })).toBeVisible();
    await expect(list.getByRole("button", { name: /teams that are out/ })).toBeVisible();
    await assertNoPagePan(page);

    // Each team is one row with its status. A tap opens its points for each event.
    const firstRow = rows.first();
    await expect(firstRow).toHaveAttribute("data-group", "locked");
    await expect(firstRow.locator(".lock-status-chip")).toBeVisible();
    await expect(list.getByText("Qual", { exact: true })).toHaveCount(0);
    await firstRow.getByTestId("ledger-list-toggle").click();
    await expect(firstRow.getByText("Qual", { exact: true })).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.stats)).toBeVisible();
    await assertNoPagePan(page);

    const shotPath = testInfo.outputPath("districts-ledger-390.png");
    await page.screenshot({ path: shotPath, fullPage: true });
    // eslint-disable-next-line no-console -- the path is printed so a human can look at the image.
    console.log(`[districts-ledger] phone screenshot: ${shotPath}`);
  });
});
