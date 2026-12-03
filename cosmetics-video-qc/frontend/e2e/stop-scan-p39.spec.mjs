import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";
import { POSTS_RESPONSE } from "./support/fixtures.mjs";
import { shotAtAllViewports } from "./support/shots.mjs";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

function responseWith(overrides = {}) {
  return {
    ...POSTS_RESPONSE,
    ...overrides,
    scan: { ...POSTS_RESPONSE.scan, ...(overrides.scan || {}) },
  };
}

async function openCompetitors(page, response, stopBodies = null) {
  await installApiMocks(page, { posts: response });
  if (stopBodies) {
    await page.route("**/api/competitors/stop", (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      stopBodies.push(route.request().postDataJSON());
      return route.fulfill(json({ success: true, runId: "scan-1", cancelRequested: true }));
    });
  }
  await page.goto("/competitors");
  await expect(page.getByText("New turmeric glow serum for the festive season")).toBeVisible();
}

test("Stop scan is hidden when idle", async ({ page }) => {
  await openCompetitors(page, responseWith({
    status: "STANDBY",
    scan: { status: "completed", results: [] },
  }));
  await expect(page.getByTestId("stop-scan")).toHaveCount(0);
});

test("Stop scan confirms, sends the run id and shows the stopping state", async ({ page }) => {
  const bodies = [];
  await openCompetitors(page, responseWith({
    status: "RUNNING",
    scan: { runId: "scan-1", status: "running", finishedAt: null, results: [] },
  }), bodies);

  await expect(page.getByTestId("stop-scan")).toBeVisible();
  await page.getByTestId("stop-scan").click();
  await expect(page.getByTestId("stop-scan-dialog")).toContainText(
    "Stop the scan after the account currently being fetched?",
  );
  await shotAtAllViewports(page, "stop-scan", "stop-dialog");
  await page.getByTestId("stop-scan-cancel").click();
  await expect(page.getByTestId("stop-scan-dialog")).toHaveCount(0);
  expect(bodies.length).toBe(0);

  await page.getByTestId("stop-scan").click();
  await page.getByTestId("stop-scan-confirm").click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0]).toEqual({ runId: "scan-1" });
  await expect(page.getByTestId("stop-scan-state")).toContainText(
    "Stop requested. The scan will stop after the current account.",
  );
  await shotAtAllViewports(page, "stop-scan", "stop-state", async () => {
    await page.getByTestId("stop-scan-state").scrollIntoViewIfNeeded();
  });
});

test("a clean scan shows a green summary with details behind the toggle", async ({ page }) => {
  await openCompetitors(page, responseWith({
    status: "SUCCESS",
    scan: {
      status: "success",
      finishedAt: "2026-11-12T07:00:00Z",
      results: [
        { competitor: "One", platform: "instagram", posts_added: 3, ads_added: 0, skipped: false, error: null },
        { competitor: "Two", platform: "tiktok", posts_added: 2, ads_added: 0, skipped: false, error: null },
      ],
    },
  }));
  const line = page.getByTestId("scan-summary-line");
  await expect(line).toHaveAttribute("data-tone", "green");
  await expect(line).toHaveText("Scan finished: 5 new posts, 0 targets failed.");
  await page.getByTestId("scan-details-toggle").click();
  const details = page.getByTestId("scan-details");
  await expect(details).toContainText("One");
  await expect(details).toContainText("Instagram");
  await expect(details).toContainText("3 new posts");
  await page.getByTestId("scan-details-close").click();
  await shotAtAllViewports(page, "stop-scan", "scan-clean", async () => {
    await page.getByTestId("scan-summary").scrollIntoViewIfNeeded();
  });
});

test("a partial scan is amber and keeps per-target messages plain", async ({ page }) => {
  await openCompetitors(page, responseWith({
    status: "PARTIAL",
    scan: {
      status: "partial",
      finishedAt: "2026-11-12T07:00:00Z",
      results: [
        { competitor: "One", platform: "instagram", posts_added: 3, ads_added: 0, skipped: false, error: null },
        { competitor: "Two", platform: "tiktok", posts_added: 0, ads_added: 0, skipped: false, error: "See https://apify.com/billing for details" },
      ],
    },
  }));
  const line = page.getByTestId("scan-summary-line");
  await expect(line).toHaveAttribute("data-tone", "amber");
  await expect(line).toHaveText("Scan finished: 3 new posts, 1 target failed.");
  await page.getByTestId("scan-details-toggle").click();
  const details = page.getByTestId("scan-details");
  await expect(details).toContainText("[link]");
  await expect(details).not.toContainText("https://");
  await page.getByTestId("scan-details-close").click();
  await shotAtAllViewports(page, "stop-scan", "scan-partial", async () => {
    await page.getByTestId("scan-summary").scrollIntoViewIfNeeded();
  });
});

test("the credit-exhausted scan shows the exact quota message", async ({ page }) => {
  await openCompetitors(page, responseWith({
    status: "PARTIAL",
    scan: {
      status: "partial",
      finishedAt: "2026-11-12T07:00:00Z",
      stoppedReason: "apify_credit_exhausted",
      skippedTargets: 4,
      results: [
        { competitor: "One", platform: "instagram", posts_added: 3, ads_added: 0, skipped: false, error: null },
        { competitor: "Two", platform: "tiktok", posts_added: 0, ads_added: 0, skipped: false, error: "monthly usage included in the Free plan" },
      ],
    },
  }));
  const line = page.getByTestId("scan-summary-line");
  await expect(line).toHaveAttribute("data-tone", "amber");
  await expect(line).toHaveText(
    "Apify credit is used up. The remaining accounts were skipped. Add credit or wait for the monthly reset.",
  );
  await shotAtAllViewports(page, "stop-scan", "scan-quota", async () => {
    await page.getByTestId("scan-summary").scrollIntoViewIfNeeded();
  });
});
