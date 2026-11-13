/**
 * C3 — the sidebar badge must distinguish a healthy worker, a worker with a
 * failed job streak and a stalled poll loop.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const WIDTHS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];

const STATES = [
  {
    name: "online-local",
    health: {
      version: 1,
      status: "ok",
      reason: "ready",
      worker: "online",
      workerKind: "local",
      deployPaused: false,
      heartbeatFreshness: "fresh",
      lastPollAgeSec: 2,
      lastJobStatus: "completed",
      lastJobFinishedAt: "2026-11-13T05:00:00.000Z",
      consecutiveDegradedOrFailedJobs: 0,
      timestamp: "2026-11-13T05:00:02.000Z",
    },
    label: "SYSTEM ONLINE",
    text: /Worker: online \(local\)/,
  },
  {
    name: "busy-job",
    health: {
      version: 1,
      status: "ok",
      reason: "ready",
      worker: "online",
      workerKind: "fly",
      deployPaused: false,
      heartbeatFreshness: "fresh",
      busy: true,
      lastPollAgeSec: 300,
      lastJobStatus: "completed",
      lastJobFinishedAt: "2026-11-13T05:00:00.000Z",
      consecutiveDegradedOrFailedJobs: 0,
      timestamp: "2026-11-13T05:00:03.000Z",
    },
    label: "SYSTEM ONLINE",
    text: /Worker: busy \(fly\)/,
  },
  {
    name: "busy-scrape",
    health: {
      version: 1,
      status: "ok",
      reason: "ready",
      worker: "online",
      workerKind: "fly",
      deployPaused: false,
      heartbeatFreshness: "fresh",
      busy: true,
      lastPollAgeSec: 2700,
      lastJobStatus: "completed",
      lastJobFinishedAt: "2026-11-13T05:00:00.000Z",
      consecutiveDegradedOrFailedJobs: 0,
      timestamp: "2026-11-13T05:00:03.000Z",
    },
    label: "SYSTEM ONLINE",
    text: /Worker: busy \(fly\)/,
  },
  {
    name: "degraded-streak",
    health: {
      version: 1,
      status: "degraded",
      reason: "recent_jobs_failing",
      worker: "online",
      workerKind: "fly",
      deployPaused: false,
      heartbeatFreshness: "fresh",
      lastPollAgeSec: 3,
      lastJobStatus: "degraded",
      lastJobFinishedAt: "2026-11-13T05:00:00.000Z",
      consecutiveDegradedOrFailedJobs: 3,
      timestamp: "2026-11-13T05:00:03.000Z",
    },
    label: "SYSTEM DEGRADED",
    text: /Last 3 jobs degraded/,
  },
  {
    name: "poll-stalled",
    health: {
      version: 1,
      status: "error",
      reason: "poll_loop_stalled",
      worker: "offline",
      workerKind: "fly",
      deployPaused: false,
      heartbeatFreshness: "fresh",
      lastPollAgeSec: 190,
      lastJobStatus: "degraded",
      lastJobFinishedAt: "2026-11-13T05:00:00.000Z",
      consecutiveDegradedOrFailedJobs: 3,
      timestamp: "2026-11-13T05:00:03.000Z",
    },
    label: "SYSTEM OFFLINE",
    text: /poll_loop_stalled/,
  },
];

for (const state of STATES) {
  test(`C3 ${state.name} badge is honest at every width`, async ({ page }) => {
    const healthPaths = [];
    page.on("request", (request) => {
      const pathname = new URL(request.url()).pathname;
      if (pathname.startsWith("/api/health")) healthPaths.push(pathname);
    });
    await installApiMocks(page);
    await page.route(/\/api\/health\/detail(\?.*)?$/, (route) => route.fulfill({
      status: state.health.status === "error" ? 503 : 200,
      contentType: "application/json",
      body: JSON.stringify(state.health),
    }));
    await page.goto("/");

    const badge = page.getByTestId("system-status-badge");
    await expect(badge).toBeVisible();
    await expect(badge.getByTestId("system-status-label")).toContainText(state.label);
    await expect(badge).toContainText(state.text);
    // R2-5: the badge reads the signed-in detail endpoint, never the public body.
    expect(healthPaths).toContain("/api/health/detail");
    expect(healthPaths.filter((pathname) => pathname === "/api/health")).toHaveLength(0);

    for (const viewport of WIDTHS) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(100);
      await badge.screenshot({
        path: `test-results/screens/c3/${state.name}-${viewport.width}.png`,
        animations: "disabled",
      });
      if (state.name === "busy-job") {
        await badge.screenshot({
          path: `test-results/screens/r2/busy-badge-${viewport.width}.png`,
          animations: "disabled",
        });
      }
    }
  });
}
