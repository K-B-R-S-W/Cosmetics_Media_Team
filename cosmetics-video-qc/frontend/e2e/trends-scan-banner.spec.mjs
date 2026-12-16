import { test, expect } from "@playwright/test";

/**
 * STEP 4 — the Trends scan banner and Cancel, on the existing fake-Supabase
 * harness.
 *
 * Every Trends endpoint is mocked here, so no Apify actor is ever reached: the
 * scan POST, the status GET and the cancel POST are recorded and answered by
 * this spec. The page is the real one.
 */

// Timestamps are RELATIVE to now: a fixed past date would eventually make the run look
// past its hard deadline, and the card would report a stalled worker instead.
const QUEUED = { id: "run-1", status: "queued", created_at: new Date().toISOString() };
const RUNNING = {
  id: "run-1",
  status: "running",
  created_at: new Date(Date.now() - 10_000).toISOString(),
  started_at: new Date(Date.now() - 10_000).toISOString(),
};

function json(route, payload, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(payload),
  });
}

async function installTrendMocks(page, state) {
  await page.route("**/api/trends/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    const method = request.method();

    if (pathname.endsWith("/api/trends/items") && method === "GET") {
      return json(route, { items: [], workerEnabled: true });
    }
    if (pathname.endsWith("/api/trends/scans/estimate")) {
      return json(route, { seedCount: 8, estimate: 0.18, isEstimate: true });
    }
    if (pathname.endsWith("/api/trends/scans/cancel") && method === "POST") {
      state.cancelRequests.push(request.postDataJSON());
      state.active = null;
      return json(route, { run: { ...QUEUED, status: "cancelled" }, jobsClosed: 1 });
    }
    if (pathname.endsWith("/api/trends/scans") && method === "POST") {
      state.posts += 1;
      state.active = { ...QUEUED };
      return json(
        route,
        {
          run: QUEUED,
          queue: {
            id: "job-1",
            run_type: "trends_scan",
            scope_key: "trends_scan:tiktok:all",
          },
          wake: state.wake,
          estimate: 0.18,
          isEstimate: true,
        },
        201,
      );
    }
    if (pathname.endsWith("/api/trends/scans") && method === "GET") {
      return json(route, { runs: [], active: state.active, seedCount: 8 });
    }
    return json(route, { error: `Unhandled Trends mock: ${pathname}` }, 500);
  });
}

function newState(overrides = {}) {
  return {
    active: null,
    posts: 0,
    cancelRequests: [],
    wake: {
      enabled: true,
      provider: "fly",
      started: true,
      already_running: false,
      reason: "started",
      message: "Worker start requested.",
    },
    ...overrides,
  };
}

async function startScan(page) {
  const button = page.getByTestId("trends-scan-button");
  await expect(button).toBeEnabled();
  await button.click();
  await page.getByTestId("trends-confirm-scan").click();
}

test("Find New Reels shows Starting worker, then Running, then nothing", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = newState();
  await installTrendMocks(page, state);
  await page.goto("/trends");
  await startScan(page);

  const banner = page.getByTestId("trends-scan-banner");
  await expect(banner).toHaveAttribute("data-state", "starting", { timeout: 15000 });
  await expect(banner).toContainText("Starting worker");

  // The worker adopts the run: the row turns running and the banner follows.
  state.active = { ...RUNNING };
  await expect(banner).toHaveAttribute("data-state", "running", { timeout: 20000 });
  // A1: the sentence is now a progress card. The state word is still shown, and the
  // real collecting detail takes the place of the old one-sentence description.
  await expect(page.getByTestId("trends-scan-phase")).toContainText("Running");

  // The run finishes; the banner disappears.
  state.active = null;
  await expect(banner).toBeHidden({ timeout: 20000 });
});

test("a disabled wake says why, and Cancel clears the queued scan", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = newState({
    wake: {
      enabled: false,
      provider: "off",
      started: false,
      already_running: false,
      reason: "disabled",
      message:
        "Automatic start-up is off, so the scan waits for a worker to be started by hand.",
    },
  });
  await installTrendMocks(page, state);
  await page.goto("/trends");
  await startScan(page);

  const banner = page.getByTestId("trends-scan-banner");
  await expect(banner).toHaveAttribute("data-state", "not_started", { timeout: 15000 });
  await expect(banner).toContainText("Queued - worker not started");
  await expect(banner).toContainText("Automatic start-up is off");
  await expect(banner).toContainText("Nothing is lost");
  // The not-started sentence uses the page's shared notice treatment, not a bare span.
  const detail = page.getByTestId("trends-scan-detail");
  await expect(detail).toHaveClass(/tr-page-notice/);
  await expect(detail.locator("svg")).toBeVisible();

  await page.getByTestId("trends-cancel-scan").click();
  await expect.poll(() => state.cancelRequests).toEqual([{ runId: "run-1" }]);
  await expect(banner).toBeHidden({ timeout: 15000 });
});

test("a scan already queued on load is shown and the button is disabled", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = newState({ active: { ...QUEUED } });
  await installTrendMocks(page, state);
  await page.goto("/trends");

  const banner = page.getByTestId("trends-scan-banner");
  await expect(banner).toHaveAttribute("data-state", "queued", { timeout: 15000 });
  await expect(banner).toContainText("Waiting for a worker");
  await expect(page.getByTestId("trends-scan-button")).toBeDisabled();
  await expect(page.getByTestId("trends-cancel-scan")).toBeVisible();
});

/**
 * The incident: the Machine restarted mid-scan, so the trend run stayed
 * "running". The worker's startup recovery closes it; the page's next status
 * poll must then drop the banner and re-enable Find New Reels WITHOUT a reload.
 */
test("an orphaned running scan stops blocking Find New Reels", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = newState({ active: { ...RUNNING } });
  await installTrendMocks(page, state);
  await page.goto("/trends");

  const banner = page.getByTestId("trends-scan-banner");
  await expect(banner).toHaveAttribute("data-state", "running", { timeout: 15000 });
  await expect(page.getByTestId("trends-scan-button")).toBeDisabled();

  // The reaper (or the API's orphan filter) drops the dead run; the 5 s poll
  // notices and the page recovers by itself.
  state.active = null;
  await expect(banner).toBeHidden({ timeout: 20000 });

  const button = page.getByTestId("trends-scan-button");
  await expect(button).toBeEnabled();
  await page.screenshot({
    path: "test-results/screens/trends/orphan-cleared-1440x900.png",
    animations: "disabled",
  });

  // And a new scan really starts from here.
  await startScan(page);
  await expect.poll(() => state.posts).toBe(1);
});

test("the recovered page holds at three widths", async ({ page }) => {
  const state = newState({ active: null });
  await installTrendMocks(page, state);

  for (const viewport of [
    { name: "1440x900", width: 1440, height: 900 },
    { name: "1024x768", width: 1024, height: 768 },
    { name: "390x844", width: 390, height: 844 },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/trends");
    await expect(page.getByTestId("trends-scan-button")).toBeEnabled();
    await expect(page.getByTestId("trends-scan-banner")).toBeHidden();
    await page.screenshot({
      path: `test-results/screens/trends/orphan-cleared-${viewport.name}.png`,
      animations: "disabled",
    });
  }
});

for (const [platform, label] of [
  ["tiktok", "TikTok"],
  ["youtube", "YouTube"],
  ["instagram", "Instagram"],
  ["facebook", "Facebook"],
]) {
  test(`a running ${label} scan is named on the card`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const state = newState({ active: { ...RUNNING, platform } });
    await installTrendMocks(page, state);
    await page.goto("/trends");

    const detail = page.getByTestId("trends-scan-detail");
    await expect(detail).toHaveText(
      `The worker is scanning ${label}. New reels appear as soon as it finishes.`,
      { timeout: 15000 },
    );
    await page.screenshot({
      path: `test-results/screens/trends/running-${platform}-1440x900.png`,
      animations: "disabled",
    });
  });
}
