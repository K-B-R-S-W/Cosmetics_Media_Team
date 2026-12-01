import { test, expect } from "@playwright/test";

/**
 * STEP 4 — the Trends scan banner and Cancel, on the existing fake-Supabase
 * harness.
 *
 * Every Trends endpoint is mocked here, so no Apify actor is ever reached: the
 * scan POST, the status GET and the cancel POST are recorded and answered by
 * this spec. The page is the real one.
 */

const QUEUED = { id: "run-1", status: "queued", created_at: "2026-11-30T10:00:00Z" };
const RUNNING = { id: "run-1", status: "running", created_at: "2026-11-30T10:00:00Z" };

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
  await expect(banner).toContainText("scanning TikTok");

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
