import { test, expect } from "@playwright/test";

/**
 * The scan progress card after the incident: a MOVING saving bar, a real saved count,
 * and a card that fills the Trends content column.
 *
 * Incident context: a live scan reached SAVING with the full result set, saved covers
 * one at a time at ~1.2 s per reel, and was SIGKILLed at the old 120 s hard deadline.
 * The banner then said "Saving 90%" for 4+ minutes because the bar was a fixed band
 * and the row stayed running until the old 420 s orphan rule. The budgets are now
 * 240 s hard / 210 s saving / 540 s orphan.
 *
 * Every Trends endpoint is mocked; no Apify actor and no database is touched.
 */

function json(route, payload, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(payload) });
}

const RUNNING = {
  id: "run-1",
  status: "running",
  created_at: "2026-12-02T22:13:49Z",
  started_at: "2026-12-02T22:13:49Z",
};

async function installMocks(page, state) {
  await page.route("**/api/trends/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const method = request.method();

    if (pathname.endsWith("/api/trends/items") && method === "GET") {
      return json(route, { items: [], workerEnabled: true });
    }
    if (pathname.endsWith("/api/trends/scans/estimate")) {
      return json(route, { seedCount: 8 });
    }
    if (pathname.endsWith("/api/trends/scans") && method === "GET") {
      return json(route, { runs: [], active: state.active, seedCount: 8 });
    }
    return json(route, { error: `Unhandled mock: ${pathname}` }, 500);
  });
}

/** A running scan whose bar must leave the frozen 90%. */
const SAVING = {
  ...RUNNING,
  progress_phase: "saving",
  progress_items: 47,
  progress_expected: 112,
};

test.describe("Trends saving progress", () => {
  test("the saving bar MOVES with saved/total and says 'Saved 47 of 112 reels'", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const state = { active: { ...SAVING } };
    await installMocks(page, state);
    await page.goto("/trends");

    const banner = page.getByTestId("trends-scan-banner");
    await expect(banner).toBeVisible({ timeout: 15000 });

    // 90 + round(47 * 10 / 112) = 94. NOT the old frozen 90.
    const bar = page.getByRole("progressbar", { name: "Scan progress" });
    await expect(bar).toHaveAttribute("aria-valuenow", "94");
    await expect(page.getByTestId("trends-scan-percent")).toHaveText("94%");

    // The real counted line, in the saving phase's own words.
    await expect(page.getByTestId("trends-scan-collected")).toHaveText("Saved 47 of 112 reels");

    await page.screenshot({
      path: "test-results/screens/trends/saving-determinate-1440x900.png",
      animations: "disabled",
    });

    // And it keeps moving as more reels are written.
    state.active = { ...SAVING, progress_items: 100 };
    await expect(bar).toHaveAttribute("aria-valuenow", "99", { timeout: 15000 });
    await expect(page.getByTestId("trends-scan-collected")).toHaveText("Saved 100 of 112 reels");
  });

  test("saving with no count yet reports the 90 floor, not a fabricated 0%", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const state = { active: { ...RUNNING, progress_phase: "saving" } };
    await installMocks(page, state);
    await page.goto("/trends");

    const bar = page.getByRole("progressbar", { name: "Scan progress" });
    await expect(bar).toHaveAttribute("aria-valuenow", "90", { timeout: 15000 });
    // No invented measurement line before the first row is written.
    await expect(page.getByTestId("trends-scan-collected")).toHaveCount(0);
  });

  test("past the hard deadline the card says the worker stopped", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Started 300 s ago: the process is killed at 240 s, so it cannot be scanning.
    const longAgo = new Date(Date.now() - 300_000).toISOString();
    const state = {
      active: { ...SAVING, started_at: longAgo, created_at: longAgo },
    };
    await installMocks(page, state);
    await page.goto("/trends");

    const detail = page.getByTestId("trends-scan-detail");
    await expect(detail).toBeVisible({ timeout: 15000 });
    await expect(detail).toContainText(/worker stopped before finishing/i);
    await expect(detail).toContainText(/closed automatically/i);
    // It must no longer claim the worker is scanning.
    await expect(detail).not.toContainText(/is scanning TikTok/i);

    // ...and the HEADLINE must agree with the detail line. "Running" above "the worker
    // stopped" is a contradiction the screenshot review caught.
    const headline = page.getByTestId("trends-scan-phase");
    await expect(headline).toHaveText(/Worker stopped/i);
    await expect(headline).not.toHaveText(/^Running$/i);
  });

  test("the card fills the content column at 1440 / 1024 / 390, determinate and indeterminate", async ({ page }) => {
    const determinate = { ...SAVING };
    // An unknown phase renders the indeterminate bar.
    const indeterminate = { ...RUNNING };

    for (const viewport of [
      { name: "1440x900", width: 1440, height: 900 },
      { name: "1024x768", width: 1024, height: 768 },
      { name: "390x844", width: 390, height: 844 },
    ]) {
      for (const [label, active] of [["determinate", determinate], ["indeterminate", indeterminate]]) {
        const state = { active: { ...active } };
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await installMocks(page, state);
        await page.goto("/trends");

        const card = page.locator(".tr-progress-card");
        await expect(card).toBeVisible({ timeout: 15000 });

        const metrics = await page.evaluate(() => {
          const cardEl = document.querySelector(".tr-progress-card");
          const track = document.querySelector(".tr-progress-track");
          const steps = document.querySelector(".tr-progress-steps");
          const shell = document.querySelector(".tr-shell");
          const rect = (node) => (node ? node.getBoundingClientRect() : null);
          return {
            card: rect(cardEl),
            track: rect(track),
            steps: rect(steps),
            shell: rect(shell),
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
          };
        });

        // No horizontal overflow at any width.
        expect(metrics.scrollWidth, `${label} overflow at ${viewport.name}`)
          .toBeLessThanOrEqual(metrics.clientWidth + 1);

        // The card spans (very nearly) the whole content column: this is the fix for
        // "capped at about half the content width".
        const share = metrics.card.width / metrics.shell.width;
        expect(share, `${label} card width share at ${viewport.name}`).toBeGreaterThan(0.9);

        // The bar stretches edge to edge INSIDE the card (minus its own padding).
        expect(metrics.track.width, `${label} track width at ${viewport.name}`)
          .toBeGreaterThan(metrics.card.width - 40);

        // The stepper uses the card's width too.
        expect(metrics.steps.width, `${label} stepper width at ${viewport.name}`)
          .toBeGreaterThan(metrics.card.width - 40);

        await page.screenshot({
          path: `test-results/screens/trends/saving-card-${label}-${viewport.name}.png`,
          animations: "disabled",
        });
      }
    }
  });
});
