import { test, expect } from "@playwright/test";

/**
 * STEP A1 + A2 - the REAL progress card, and the auto-refresh when a scan ends.
 *
 * Every Trends endpoint is mocked, so no Apify actor is reached and no scan is
 * started. The page is the real one. The point is the arithmetic on screen: the bar
 * is driven by the row's real progress fields, it is INDETERMINATE when those are
 * null (the migration may not be applied), and the grid reloads once when the scan
 * stops being active.
 */

const QUEUED = { id: "run-1", status: "queued", created_at: new Date().toISOString() };
// A live scan's timestamps must be RELATIVE to now: a fixed past date becomes "past the
// hard deadline" as the clock advances, and the card would (correctly) report a stalled
// worker instead of a running one.
const RUNNING = {
  id: "run-1",
  status: "running",
  created_at: new Date(Date.now() - 10_000).toISOString(),
  started_at: new Date(Date.now() - 10_000).toISOString(),
};

function json(route, payload, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(payload) });
}

function item(videoId, caption) {
  return {
    video_id: videoId,
    link: `https://www.tiktok.com/@creator/video/${videoId}`,
    creator_name: "beauty by sam",
    creator_followers: 4200,
    // Above the page's DEFAULT_MIN_VIEWS (5,000), so the default filter keeps it.
    views: 512345,
    likes: 41234,
    comments: 220,
    shares: 8123,
    saves: 900,
    duration_sec: 18.4,
    caption,
    posted_at: new Date(Date.now() - 86_400_000).toISOString(),
    first_seen_at: new Date().toISOString(),
    last_seen_at: new Date().toISOString(),
    status: "new",
    video_status: "none",
    video_key: null,
    outlier: 122,
    share_rate: 0.0159,
    found_by: ["skincare meme"],
  };
}

async function installMocks(page, state) {
  await page.route("**/api/trends/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const method = request.method();

    if (pathname.endsWith("/api/trends/items") && method === "GET") {
      state.itemReads += 1;
      return json(route, { items: state.items, workerEnabled: true });
    }
    if (pathname.endsWith("/api/trends/scans/estimate")) {
      return json(route, { seedCount: 8 });
    }
    if (pathname.endsWith("/api/trends/scans") && method === "GET") {
      state.statusReads += 1;
      return json(route, {
        runs: state.runs || [],
        active: state.active,
        seedCount: 8,
      });
    }
    if (pathname.endsWith("/api/trends/scans")) {
      return json(route, { run: QUEUED, queue: {}, wake: { enabled: true, started: true }, estimate: 0.1 }, 201);
    }
    return json(route, { error: `Unhandled mock: ${pathname}` }, 500);
  });
}

test("the bar is determinate from the row's real collecting count", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = {
    items: [],
    statusReads: 0,
    itemReads: 0,
    active: {
      ...RUNNING,
      progress_phase: "collecting",
      progress_items: 47,
      progress_expected: 120,
    },
    runs: [],
  };
  await installMocks(page, state);
  await page.goto("/trends");

  const banner = page.getByTestId("trends-scan-banner");
  await expect(banner).toBeVisible({ timeout: 15000 });

  // round(47 * 80 / 120) = 31. The ARIA value is the SAME number that is drawn.
  const bar = page.getByRole("progressbar", { name: "Scan progress" });
  await expect(bar).toHaveAttribute("aria-valuenow", "31");
  await expect(bar).toHaveAttribute("aria-valuemin", "0");
  await expect(bar).toHaveAttribute("aria-valuemax", "100");

  // The collected line states the real numbers, not an estimate.
  await expect(page.getByTestId("trends-scan-collected")).toContainText("Collected 47 of up to 120 reels");
  // The phase is announced in words as well as colour.
  await expect(page.getByTestId("trends-scan-phase")).toContainText(/Running/i);
  // Elapsed time is shown.
  await expect(page.getByTestId("trends-scan-elapsed")).toContainText(/elapsed/);

  await page.screenshot({ path: "test-results/screens/trends/progress-1440x900.png", animations: "disabled" });
});

test("with no progress columns the bar is indeterminate, never a fake percent", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // This is the deployment where migration 054 is not applied yet.
  const state = { items: [], statusReads: 0, itemReads: 0, active: { ...RUNNING }, runs: [] };
  await installMocks(page, state);
  await page.goto("/trends");

  const banner = page.getByTestId("trends-scan-banner");
  await expect(banner).toBeVisible({ timeout: 15000 });
  await expect(banner).toHaveAttribute("data-indeterminate", "true");

  const bar = page.getByRole("progressbar", { name: "Scan progress" });
  await expect(bar).not.toHaveAttribute("aria-valuenow", /.*/);
  await expect(bar).toHaveAttribute("aria-valuetext", /not known yet/);
  // No percentage is printed anywhere in the card.
  await expect(banner).not.toContainText(/\d+%/);
});

test("polling is 3 s and stops as soon as no scan is active", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = {
    items: [],
    statusReads: 0,
    itemReads: 0,
    active: { ...RUNNING, progress_phase: "saving" },
    runs: [],
  };
  await installMocks(page, state);
  await page.goto("/trends");
  await expect(page.getByTestId("trends-scan-banner")).toBeVisible({ timeout: 15000 });

  const before = state.statusReads;
  await page.waitForTimeout(3500);
  expect(state.statusReads, "a poll happened inside ~3 s").toBeGreaterThan(before);

  // The scan ends: the banner goes, and the 3 s poll stops with it.
  state.active = null;
  await expect(page.getByTestId("trends-scan-banner")).toBeHidden({ timeout: 15000 });
  const afterEnd = state.statusReads;
  await page.waitForTimeout(3500);
  expect(state.statusReads, "no status reads after the scan ended").toBe(afterEnd);
});

test("A2: the grid reloads exactly once and reports the real outcome", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = {
    items: [],
    statusReads: 0,
    itemReads: 0,
    active: { ...RUNNING, progress_phase: "saving" },
    runs: [{ id: "run-0", status: "succeeded" }],
  };
  await installMocks(page, state);
  await page.goto("/trends");
  await expect(page.getByTestId("trends-scan-banner")).toBeVisible({ timeout: 15000 });
  const readsBefore = state.itemReads;

  // The scan finishes with real new reels and a real kept count.
  state.active = null;
  state.items = [item("7700000000000000001", "a brand new reel")];
  state.runs = [{ id: "run-1", status: "succeeded", items_kept: 1 }];

  const outcome = page.getByTestId("trends-scan-outcome");
  await expect(outcome).toBeVisible({ timeout: 15000 });
  await expect(outcome.getByTestId("trends-scan-outcome-title")).toHaveText("Scan complete");
  await expect(outcome.getByTestId("trends-scan-outcome-sentence")).toHaveText(
    "1 new reel is in Latest Trends.",
  );
  await expect(outcome).toHaveAttribute("data-tone", "succeeded");
  // The new reel appeared WITHOUT a manual refresh.
  await expect(page.getByTestId("trend-card-7700000000000000001")).toBeVisible();
  // Exactly one extra items read: it is not polling the grid.
  expect(state.itemReads - readsBefore).toBe(1);

  await page.screenshot({ path: "test-results/screens/trends/scan-outcome-1440x900.png", animations: "disabled" });
});

test("A2: a failed run shows its error_msg, not a success", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = {
    items: [],
    statusReads: 0,
    itemReads: 0,
    active: { ...RUNNING },
    runs: [],
  };
  await installMocks(page, state);
  await page.goto("/trends");
  await expect(page.getByTestId("trends-scan-banner")).toBeVisible({ timeout: 15000 });

  state.active = null;
  state.runs = [{ id: "run-1", status: "failed", error_msg: "Apify run ended TIMED-OUT" }];

  const outcome = page.getByTestId("trends-scan-outcome");
  await expect(outcome).toBeVisible({ timeout: 15000 });
  await expect(outcome).toHaveAttribute("data-tone", "failed");
  await expect(outcome).toHaveAttribute("role", "alert");
  await expect(outcome.getByTestId("trends-scan-outcome-sentence")).toContainText(
    /TikTok took too long to answer/,
  );
  await expect(outcome).not.toContainText(/new reel/);
  // The technical text lives behind Details, never in the headline sentence.
  await expect(outcome.getByTestId("trends-scan-outcome-sentence")).not.toContainText("TIMED-OUT");
  await outcome.getByTestId("trends-scan-outcome-details").click();
  await expect(outcome.getByTestId("trends-scan-outcome-raw")).toContainText("TIMED-OUT");
});

test("the progress card holds at 1440 / 1024 / 390 with no horizontal overflow", async ({ page }) => {
  const state = {
    items: [],
    statusReads: 0,
    itemReads: 0,
    active: { ...RUNNING, progress_phase: "collecting", progress_items: 47, progress_expected: 120 },
    runs: [],
  };
  await installMocks(page, state);

  for (const viewport of [
    { name: "1440x900", width: 1440, height: 900 },
    { name: "1024x768", width: 1024, height: 768 },
    { name: "390x844", width: 390, height: 844 },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/trends");
    await expect(page.getByTestId("trends-scan-banner")).toBeVisible({ timeout: 15000 });

    // Nothing spills past the viewport width.
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflow.scrollWidth, `horizontal overflow at ${viewport.name}`)
      .toBeLessThanOrEqual(overflow.clientWidth + 1);

    await page.screenshot({
      path: `test-results/screens/trends/progress-${viewport.name}.png`,
      animations: "disabled",
    });
  }
});
