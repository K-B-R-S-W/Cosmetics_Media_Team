/**
 * RUN 15 / F2-06: a deliberate deploy pause must not look like an incident.
 *
 * `healthContract` answers `status: "degraded", reason: "deployment_paused"` while the
 * deploy gate holds claims so a deploy can drain. That is a routine, expected state.
 * The badge mapped every `degraded` status to the red SYSTEM DEGRADED theme, so a
 * normal release looked like a failing worker.
 *
 * The API contract is unchanged on purpose (same HTTP status, same reason string), so
 * existing consumers keep working; only the display state gains `paused`.
 *
 * Promoted from e2e/audit/deploypause.audit.spec.mjs into the normal suite.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const HEALTH = {
  status: "ok",
  worker: "online",
  heartbeatFreshness: "fresh",
  displayState: "online",
  deployPaused: false,
  queue: { analysisQueued: 0, analysisRunning: 0, scraperQueued: 0, scraperRunning: 0 },
};

async function mountDashboard(page, detail) {
  await installApiMocks(page);
  await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json(detail)));
  await page.route(/\/api\/health(\?.*)?$/, (r) => r.fulfill(json(detail)));
  await page.route(/\/api\/dashboard(\?.*)?$/, (r) => r.fulfill(json({
    videosAnalyzed: 0, mustFixRate: "0.0%", avgQcScore: "--", calibrationMape: "--",
    presenters: [], leaderboard: { rows: [], total: 0, accounts: 0, metric: "followers" },
    asOf: null, recentReports: [],
  })));
  await page.goto("/");
  await expect(page.getByText(/Content Intelligence Dashboard/i)).toBeVisible();
}

test.describe("RUN 15 / F2-06 deploy pause is not an incident", () => {
  test("control: a real degraded state still reads SYSTEM DEGRADED in red", async ({ page }) => {
    await mountDashboard(page, {
      ...HEALTH, status: "degraded", reason: "recent_jobs_failing", consecutiveDegradedOrFailedJobs: 3,
    });
    const body = page.locator("body");
    await expect(body).toContainText("SYSTEM DEGRADED");
    await expect(body).toContainText("3 jobs degraded");
  });

  test("a deliberate deploy pause reads PAUSED FOR DEPLOY", async ({ page }) => {
    await mountDashboard(page, {
      ...HEALTH,
      status: "degraded",
      reason: "deployment_paused",
      deployPaused: true,
      displayState: "degraded",
    });
    const body = page.locator("body");
    await expect(body).toContainText("PAUSED FOR DEPLOY");
    await expect(body).not.toContainText("SYSTEM DEGRADED");
  });

  test("the on-demand display state also maps deployment_paused to paused", async ({ page }) => {
    await mountDashboard(page, {
      ...HEALTH,
      onDemandWorker: true,
      status: "degraded",
      reason: "deployment_paused",
      deployPaused: true,
      displayState: "degraded",
    });
    const body = page.locator("body");
    await expect(body).toContainText("PAUSED FOR DEPLOY");
    await expect(body).not.toContainText("SYSTEM DEGRADED");
  });
});
