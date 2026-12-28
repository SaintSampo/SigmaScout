import { test, expect } from "@playwright/test";
import { assertNoPagePan } from "./support/scrollRegions.js";

/**
 * The District Locks tab (phase 10), at 1440x900 and at 390px.
 *
 * RUNS AGAINST THE DEPLOYED ORIGIN ONLY. It is registered on `desktop` and
 * `phone-390` in `playwright.config.ts` and on NO `local-*` project: the point
 * of this spec is the deployed page reading the republished district artifact
 * out of R2, which a local preview reaches only through the `/v1` proxy. It is
 * therefore run by 10-09 from the main context AFTER the deploy and the
 * republish, never by an executor (an executor subagent's sandbox denies all
 * network Bash, project memory `project_subagent_network_block`).
 *
 * NO SELECTOR HERE IS INVENTED. Every literal below was grepped out of the
 * shipped source that renders it, and every grep's output line is in
 * `10-08-SUMMARY.md` (`e2e/support/simulation.ts`'s own rule). This file
 * imports nothing from `apps/web/src`, following this suite's precedent.
 *
 * THE TARGET DISTRICT IS FINISHED. `2026pnw`'s season is over, so the pinned
 * counts below are stable facts about a published artifact rather than a
 * moment inside a live weekend. A failure on one of them means the published
 * VERDICTS moved, which is a finding to triage, not spec drift to soften.
 *
 * FIRST EXECUTION. 10-08 wrote and registered this spec without running it, so
 * 10-09's run is its first. A failure there is as likely to be spec drift as a
 * site defect and both must be triaged rather than one assumed.
 */

// ---------------------------------------------------------------------------
// Pinned constants, each with the source it was derived from.
// ---------------------------------------------------------------------------

/** The finished district this spec targets. `data/fixtures/phase10/district-2026pnw.json`'s own `districtKey`. */
const DISTRICT_KEY = "2026pnw";
const SEASON = 2026;

/** `districts-index-2026.json`'s row for this district: `teamCount`. Also the artifact's `teams.length` and `insights.teamCount`. */
const ROSTER_SIZE = 126;

/** `districts-index-2026.json`'s row for this district: `dcmpSlots`. Also the artifact's own `dcmpSlots`. */
const DCMP_SLOTS = 50;

/**
 * The artifact's own `districtLock.status` census: 42 `locked` plus 8
 * `lockedAward`. The Locked CHIP counts both, because `lockedAward` is a note
 * on one status rather than a second status (`districtLedgerStatus.ts`).
 *
 * THE TWO PINS CHECK EACH OTHER: on a finished district every slot that can be
 * locked is locked, so `PREQUALIFIED_COUNT + LOCKED_COUNT` must equal
 * `DCMP_SLOTS`. If both numbers drifted together the equality below would
 * still catch the drift against the index's own slot count.
 */
const LOCKED_COUNT = 50;

/** No team in this artifact carries a `prequalified` verdict. */
const PREQUALIFIED_COUNT = 0;

/**
 * Locked out on the Live view. Since quick task 261005-04t the Live view of a
 * district whose championship has started shows its FIELD, and on `2026pnw`
 * that reads 76 Locked out and no Declined team, measured on the committed
 * fixture with a finished state on every row and on the live 2026 artifacts.
 */
const LOCKED_OUT_COUNT = 76;

/**
 * A district whose Live view shows Declined teams (quick task 261005-04t,
 * D-06), measured twice on 2026-10-05 (the live artifacts and the local
 * corpus): 100 Locked, 8 Declined, 92 Locked out. Locked equals its slot count.
 */
const DECLINED_DISTRICT_KEY = "2026ne";
const DECLINED_DISTRICT_LOCKED = 100;
const DECLINED_DISTRICT_DECLINED = 8;
const DECLINED_DISTRICT_LOCKED_OUT = 92;

/**
 * Test ids, transcribed by hand from shipped source (an e2e spec does not
 * import app source). Each comment names the file and the line the literal
 * was grepped out of, as of 2026-09-25.
 */
const TEST_IDS = {
  /** `routes/districts.tsx:228` — the District Locks `TabsContent`. */
  ledgerPanel: "road-to-district-champs-panel",
  /** `routes/districts.tsx:231` — the Champ Locks `TabsContent`, the scoped removal control. */
  champPanel: "champ-locks-panel",
  /** `DistrictLedger.tsx:686` — the tab's own root. */
  ledgerTab: "district-ledger-tab",
  /** `DistrictLedger.tsx:477` — the one controls card. */
  controls: "district-ledger-controls",
  /** `LocksMilestonePicker.tsx:156` — the milestone picker's root, which keeps the old rewind control's id. */
  rewind: "district-ledger-rewind",
  /** The picker's Event row: one button per event of the chosen week, the chosen one pressed, each carrying `data-event`. */
  pickerEvent: "locks-picker-event",
  /** `LocksMilestonePicker.tsx:182` — the Season start pill; carries `aria-pressed`. */
  pickerSeasonStart: "locks-picker-season-start",
  /** `LocksMilestonePicker.tsx:191` — the Live pill; carries `aria-pressed`. */
  pickerLive: "locks-picker-live",
  /** `LocksMilestonePicker.tsx:244` — the previous milestone arrow. */
  pickerPrev: "locks-picker-prev",
  /** `LocksMilestonePicker.tsx:258` — the next milestone arrow. */
  pickerNext: "locks-picker-next",
  /** `LocksMilestonePicker.tsx:269` — the text beside the arrows naming the next stop. */
  pickerNextText: "locks-picker-next-text",
  /** `LocksChrome.tsx` — the find box and the All, Locked, Still open, Out filter, shared by BOTH tabs. */
  toolbar: "locks-toolbar",
  /** `LocksChrome.tsx` — the three counts and the line, above the table. */
  stats: "locks-stats",
  /** `LocksChrome.tsx` — teams locked into one of the district's own places. */
  countLocked: "locks-count-locked",
  /** `DistrictLedger.tsx:715` — one table row; carries `data-team`. */
  row: "district-ledger-row",
  /** `LedgerParts.tsx`'s `TeamCell` — the Team cell, NOT pinned since sketch 025: it scrolls with the table. */
  teamCell: "district-ledger-team-cell",
  /** `DistrictLedger.tsx:151` — the Status cell. */
  statusCell: "district-ledger-status-cell",
  /** `DistrictLedger.tsx:734` — the Grand total cell. */
  grandTotal: "district-ledger-grand-total",
  /** `ChampLocksLedger.tsx`'s own root — the sketch 022 ledger, which replaced the pre phase 10 champ table on 2026-09-26. */
  champLedgerTab: "champ-ledger-tab",
  /** `ChampLocksLedger.tsx`'s one controls card. */
  champControls: "district-ledger-controls",
  /** `ChampLocksLedger.tsx`'s table row; carries `data-team` and `data-row`, two per team. */
  champRow: "champ-ledger-row",
  /** `LedgerParts.tsx`'s `ControlsCard` stat line, shared by BOTH tabs. */
  statLine: "district-ledger-stat-line",
} as const;

/**
 * The cutoff's four labels, transcribed from
 * `districtLedgerCopy.ts`'s `DISTRICT_LEDGER_CUTOFF_LABELS` as of 2026-09-26
 * (quick task 260926-37q). The stat line prints exactly one of them.
 */
const CUTOFF_LABELS = {
  predicted: "Predicted cutoff",
  predictedDistrictOnly: "Predicted cutoff (district only)",
  settled: "Cutoff",
  capacityUnknown: "Capacity not published",
} as const;

/**
 * The RETIRED wording, for one assertion: no rendered text on either tab still
 * carries it. It was the stat line's own label and the grand total plot's
 * marker label in `districtLedgerCopy.ts`, both deleted by quick task
 * 260926-37q.
 *
 * ASSEMBLED FROM PARTS rather than typed, so the repo wide grep that enforces
 * the retirement stays clean — the same device, and the same reason,
 * `DistrictLedger.test.tsx` uses to name the plus minus without typing it.
 */
const RETIRED_CUTOFF_WORDING = ["Today", String.fromCharCode(0x27), "s line"].join("");

/** The `data-status` of a team that earned a place and is not in the field. It counts with the teams that are out. */
const DECLINED_STATUS = "declined";

/** The PRE RENAME first tab id, retired in phase 10. `searchParams.ts:315`'s own rename note names it. */
const PRE_RENAME_TAB_ID = "district-locks";

/** The Rewind position search param. `searchParams.ts:358`. */
const REWIND_PARAM = "at";

/** The plus minus sign, which must never render on this tab (10-CONTEXT.md, locked). */
const PLUS_MINUS = "±";

function districtUrl(tab?: string, districtKey: string = DISTRICT_KEY): string {
  const base = `/districts?year=${SEASON}&district=${districtKey}`;
  return tab === undefined ? base : `${base}&tab=${tab}`;
}

/** The ledger's own horizontal scroll region: the direct `overflow-x-auto` child of the tab root (`DistrictLedger.tsx:697`). */
// The shared Table component wraps the table in its own horizontal scroller
// inside the data card, so the region that overflows is the wrapper holding
// the table, not the card (measured live 2026-09-25: table 1445px inside a
// 340px wrapper at 390px, the card itself never overflowing).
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
    // A 126 team roster, two rows a team, nine columns, and the page polls.
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    // No `?tab=` at all: the renamed tab is the default.
    await page.goto(districtUrl());
    await expect(page.getByTestId(TEST_IDS.ledgerPanel)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.ledgerTab)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.controls)).toBeVisible();

    const rows = page.getByTestId(TEST_IDS.row);
    await expect(rows.first()).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.stats)).toBeVisible();

    // LOCKED TEAMS LEAD THE TABLE: the first rows on screen are locked, and a long group folds behind "Show more".
    await expect(rows.first()).toHaveAttribute("data-group", "locked");
    await expect(page.getByTestId("ledger-more-locked")).toBeVisible();
    await expect(page.getByTestId("ledger-more-out")).toBeVisible();

    // On the Live view of a finished district the page shows the District
    // Championship FIELD: every team is locked or out, and none is still open.
    const counts = { all: await groupCount(page, "All"), locked: await groupCount(page, "Locked"), open: await groupCount(page, "Still open"), out: await groupCount(page, "Out") };
    // eslint-disable-next-line no-console -- printed so a failed pin names what the page read.
    console.log(`[districts-ledger] group counts: ${JSON.stringify(counts)}`);

    // A FAILURE ON ANY PIN BELOW MEANS THE PUBLISHED VERDICTS MOVED. That is a
    // finding to triage against the artifact, never a number to soften here.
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

    /**
     * THE PREDICTED CUTOFF, on the stat line (quick task 260926-37q).
     *
     * `2026pnw` is finished, so the SETTLED label is the reading here: every
     * team still racing for points is done, the figure carries no tilde and
     * no likely range sits beside it. The retired wording must appear nowhere
     * on the page at all.
     */
    const districtStatLine = page.getByTestId(TEST_IDS.statLine);
    await expect(districtStatLine).toBeVisible();
    const districtStatText = (await districtStatLine.innerText()).trim();
    // eslint-disable-next-line no-console -- printed for the SUMMARY's measured-figure obligation.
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
    // The old range input is gone for good.
    await expect(picker.locator("input[type=range]")).toHaveCount(0);
    // The stops carry `data-milestone`; exactly thirteen per event: Schedule, three quartiles, Quals done, Alliances, Round 1 to Round 5, Finals, Awards.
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

    // Reloading that URL lands on the same event and the same stop. The rewind
    // loads the started events' artifacts first, so this polls.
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

    // At this rewound position a race is open again, so the line is a
    // prediction: a range and a warning, never one total that reads as safe.
    // The runs land a moment after the rows do, so this waits out "pending".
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
      expect(rewoundStat, "a predicted line always carries its warning").toContain("This line can move. Only Locked is a guarantee.");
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
      "the shipped floor read 2 Locked here on the committed fixture because it counted District Championship points (quick task 261005-04t); a failure is a finding to triage against the artifact, never a number to soften";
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
    // The tab schema falls an unrecognised id back to the default, and the
    // renamed tab IS the default, so every pre-rename shared link still works.
    await page.goto(districtUrl(PRE_RENAME_TAB_ID));
    await expect(page.getByTestId(TEST_IDS.ledgerPanel)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.ledgerTab)).toBeVisible();
    // The tabs primitive keeps the inactive panel mounted, empty and hidden,
    // so the honest assertion is hidden, not absent.
    await expect(page.getByTestId(TEST_IDS.champPanel)).toBeHidden();
  });

  test("the Champ Locks panel renders the two row ledger, so the replacement is provably scoped", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(districtUrl("champ-locks"));
    // Asserted POSITIVELY by the champ tier's own test ids: a spec that
    // silently matched nothing could otherwise pass by absence alone.
    await expect(page.getByTestId(TEST_IDS.champPanel)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.champLedgerTab)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.champControls)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.toolbar)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.stats)).toBeVisible();
    // TWO rows per team, so a count of one would mean the fold collapsed.
    const rows = page.getByTestId(TEST_IDS.champRow);
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeGreaterThan(1);

    // THE CUTOFF, on this tab's own stat line. `2026pnw` is finished, so the
    // settled label is the expected reading; the assertion accepts any of the
    // four so a rerun mid season is a finding rather than a red spec.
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
    // Set here, not inherited: both deployed projects collect this file, and
    // under `desktop` the project's own viewport would show the table.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(districtUrl());
    await expect(page.getByTestId(TEST_IDS.ledgerPanel)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.ledgerTab)).toBeVisible();

    // A phone gets the list whatever the URL says: it has no room for the table.
    const list = page.getByTestId("ledger-list");
    await expect(list).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.row)).toHaveCount(0);
    // A finished district: the first ten locked teams, the rest behind "Show more", and the out teams folded away.
    const rows = page.getByTestId("ledger-list-row");
    await expect(rows).toHaveCount(10);
    await expect(list.getByRole("button", { name: /locked teams/ })).toBeVisible();
    await expect(list.getByRole("button", { name: /teams that are out/ })).toBeVisible();
    await assertNoPagePan(page);

    // Each team is a small table of its own: its status, and a row of points for each event.
    const firstRow = rows.first();
    await expect(firstRow).toHaveAttribute("data-group", "locked");
    await expect(firstRow.locator(".lock-status-chip")).toBeVisible();
    await expect(list.getByText("Qual", { exact: true })).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.stats)).toBeVisible();
    await assertNoPagePan(page);

    const shotPath = testInfo.outputPath("districts-ledger-390.png");
    await page.screenshot({ path: shotPath, fullPage: true });
    // eslint-disable-next-line no-console -- the path is printed so a human can look at the image.
    console.log(`[districts-ledger] phone screenshot: ${shotPath}`);
  });
});
