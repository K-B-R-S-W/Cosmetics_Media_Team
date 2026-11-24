/**
 * RUN 14 — evidence for the "deployment pause reads as SYSTEM DEGRADED" finding.
 *
 * healthContract returns { status: "degraded", reason: "deployment_paused" } when the
 * deploy gate has set the pause key. That is a deliberate, expected state: the operator
 * paused claims so a deploy can drain. The badge maps any "degraded" status to a red
 * alert icon with the label SYSTEM DEGRADED, so a routine deploy looks like an incident.
 *
 * Control: reason "recent_jobs_failing" (a real degraded state) must ALSO read
 * SYSTEM DEGRADED — proving the assertion can tell the two apart only by the reason
 * line, not by the badge. If the control failed, the test would be unable to
 * distinguish the two states and would prove nothing.
 */
import { test, expect } from "@playwright/test";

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
  await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json(detail)));
  await page.route(/\/api\/health(\?.*)?$/, (r) => r.fulfill(json(detail)));
  await page.route(/\/api\/dashboard(\?.*)?$/, (r) => r.fulfill(json({
    videosAnalyzed: 0, mustFixRate: "0.0%", avgQcScore: "--", calibrationMape: "--",
    presenters: [], leaderboard: { rows: [], total: 0, accounts: 0, metric: "followers" },
    asOf: null, recentReports: [],
  })));
  await page.route(/\/api\/competitors(\?.*)?$/, (r) => r.fulfill(json({ posts: [] })));
  await page.goto("/");
  await expect(page.getByText(/Content Intelligence Dashboard/i)).toBeVisible();
}

test.describe("RUN 14 / deployment pause label", () => {
  test("control: a real degraded state reads SYSTEM DEGRADED", async ({ page }) => {
    await mountDashboard(page, { ...HEALTH, status: "degraded", reason: "recent_jobs_failing", consecutiveDegradedOrFailedJobs: 3 });
    const body = page.locator("body");
    await expect(body).toContainText("SYSTEM DEGRADED");
    // The reason itself is not painted; the streak is. This is what a real
    // incident looks like on the badge.
    await expect(body).toContainText("3 jobs degraded");
  });

  test("a deliberate deploy pause is indistinguishable from that incident", async ({ page }) => {
    await mountDashboard(page, {
      ...HEALTH,
      status: "degraded",
      reason: "deployment_paused",
      deployPaused: true,
      displayState: "degraded",
    });
    const body = page.locator("body");
    // Same red alert, same label as the control above. A routine deploy gate
    // (claims paused so the worker can drain) therefore looks like a failure.
    await expect(body).toContainText("SYSTEM DEGRADED");
    // And nothing on the badge says "paused" or "deploying".
    const text = await body.innerText();
    expect(text).not.toMatch(/paused|pausing|deploying/i);
  });
});
