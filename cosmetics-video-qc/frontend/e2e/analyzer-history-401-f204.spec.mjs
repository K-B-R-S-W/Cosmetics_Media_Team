/**
 * RUN 15 / F2-04: "Load older" must sign out on 401, like every other fetch.
 *
 * F-06 gave the app one rule: a 401 means the session is gone, so stop and go to
 * /login with a same-origin next path — never paint the API's auth text as a data
 * error. `loadHistory` and `loadActiveJobs` followed it; `loadMoreHistory` did not,
 * so an expired session on page 2 left the tab signed in with "Authentication
 * required" on screen, still polling.
 *
 * Promoted from e2e/audit/evidence.audit.spec.mjs into the normal suite.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const HEALTH = { status: "ok", worker: "online", heartbeatFreshness: "fresh" };

const HISTORY_ROW = {
  id: "720171ee-0000-4000-8000-000000000001",
  jobId: "720171ee-0000-4000-8000-000000000002",
  filename: "audit-history.mp4",
  createdAt: "2026-11-01T10:00:00.000Z",
  verdict: "READY",
  mustFixCount: 0,
  status: "completed",
};

async function mountAnalyzer(page, { historyFirst, historyMore }) {
  await installApiMocks(page);
  await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json(HEALTH)));
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (r) => r.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (r) => r.fulfill(json({ state: "off" })));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("cursor")) return historyMore(route);
    return historyFirst(route);
  });
  await page.goto("/analyzer");
}

test.describe("RUN 15 / F2-04 Load older handles 401", () => {
  test("control: a 401 on the first history page redirects to /login", async ({ page }) => {
    await mountAnalyzer(page, {
      historyFirst: (route) => route.fulfill(json({ error: "Authentication required" }, 401)),
      historyMore: (route) => route.fulfill(json({ error: "Authentication required" }, 401)),
    });

    await page.waitForURL(/\/login(\?|$)/, { timeout: 15_000 });
    expect(new URL(page.url()).searchParams.get("next")).toBe("/analyzer");
  });

  test("a 401 on Load older redirects instead of showing the auth text", async ({ page }) => {
    await mountAnalyzer(page, {
      historyFirst: (route) => route.fulfill(json({
        jobs: [HISTORY_ROW],
        nextCursor: "2026-11-01T10:00:00.000Z_720171ee-0000-4000-8000-000000000001",
      })),
      historyMore: (route) => route.fulfill(json({ error: "Authentication required" }, 401)),
    });

    await expect(page.getByText("audit-history.mp4")).toBeVisible();
    await page.getByRole("button", { name: /Load older/i }).click();

    await page.waitForURL(/\/login(\?|$)/, { timeout: 15_000 });
    expect(new URL(page.url()).searchParams.get("next")).toBe("/analyzer");
    const body = await page.locator("body").innerText();
    expect(body).not.toContain("Authentication required");
  });

  test("control: a 500 on Load older is still an inline error, not a sign-out", async ({ page }) => {
    await mountAnalyzer(page, {
      historyFirst: (route) => route.fulfill(json({
        jobs: [HISTORY_ROW],
        nextCursor: "2026-11-01T10:00:00.000Z_720171ee-0000-4000-8000-000000000001",
      })),
      historyMore: (route) => route.fulfill(json({ error: "Internal server error" }, 500)),
    });

    await expect(page.getByText("audit-history.mp4")).toBeVisible();
    await page.getByRole("button", { name: /Load older/i }).click();

    await expect(page.getByText(/Internal server error/i)).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/analyzer");
  });
});
