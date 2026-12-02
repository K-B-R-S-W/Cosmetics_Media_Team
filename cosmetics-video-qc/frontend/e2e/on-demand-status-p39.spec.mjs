import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";
import { shotAtAllViewports } from "./support/shots.mjs";

const NOW = "2026-11-12T06:00:00.000Z";

const queue = (overrides = {}) => ({
  analysisQueued: 0,
  analysisRunning: 0,
  scraperQueued: 0,
  scraperRunning: 0,
  oldestQueuedAt: null,
  queuedAgeSec: 0,
  ...overrides,
});

const health = (displayState, overrides = {}) => ({
  version: 1,
  status: "error",
  reason: "heartbeat_absent",
  worker: "offline",
  deployPaused: false,
  heartbeatFreshness: "absent",
  timestamp: NOW,
  onDemandWorker: true,
  queue: queue(),
  displayState,
  ...overrides,
});

async function mockHealth(page, body, status = 200) {
  await page.route("**/api/health/detail", (route) => route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  }));
}

async function openCompetitors(page, body, status = 200) {
  await installApiMocks(page);
  await mockHealth(page, body, status);
  await page.goto("/competitors");
  await expect(page.getByTestId("system-status-badge")).toBeVisible();
}

test("on-demand standby is neutral", async ({ page }) => {
  await openCompetitors(page, health("standby"), 503);
  const badge = page.getByTestId("system-status-badge");
  await expect(badge).toHaveAttribute("data-status", "standby");
  await expect(badge).toContainText("Standby: starts automatically when work is queued");
  await expect(badge).not.toContainText("SYSTEM OFFLINE");
  await shotAtAllViewports(page, "on-demand-status", "standby", async () => {
    await badge.scrollIntoViewIfNeeded();
  });
});

test("on-demand queued work shows Waking until a heartbeat arrives", async ({ page }) => {
  await openCompetitors(page, health("starting", {
    queue: queue({ analysisQueued: 1, oldestQueuedAt: NOW, queuedAgeSec: 12 }),
  }), 503);
  const badge = page.getByTestId("system-status-badge");
  // displayStateOf normalises the raw `starting` display state to `waking`.
  await expect(badge).toHaveAttribute("data-status", "waking");
  await expect(badge).toContainText("WAKING WORKER");
  await expect(badge).toContainText("Work is queued. Waiting for the worker heartbeat.");
  await expect(badge).not.toContainText("SYSTEM OFFLINE");
  await shotAtAllViewports(page, "on-demand-status", "waking", async () => {
    await badge.scrollIntoViewIfNeeded();
  });
});

test("on-demand fresh heartbeat is online", async ({ page }) => {
  await openCompetitors(page, health("online", {
    status: "ok",
    reason: "ready",
    worker: "online",
    heartbeatFreshness: "fresh",
  }), 200);
  const badge = page.getByTestId("system-status-badge");
  await expect(badge).toHaveAttribute("data-status", "online");
  await expect(badge).toContainText("SYSTEM ONLINE");
  await shotAtAllViewports(page, "on-demand-status", "online", async () => {
    await badge.scrollIntoViewIfNeeded();
  });
});

test("on-demand stale queued work turns red after 90 seconds", async ({ page }) => {
  await openCompetitors(page, health("problem", {
    reason: "heartbeat_absent",
    queue: queue({ analysisQueued: 1, oldestQueuedAt: NOW, queuedAgeSec: 120 }),
  }), 503);
  const badge = page.getByTestId("system-status-badge");
  await expect(badge).toHaveAttribute("data-status", "problem");
  await expect(badge).toContainText("SYSTEM OFFLINE");
  await shotAtAllViewports(page, "on-demand-status", "problem", async () => {
    await badge.scrollIntoViewIfNeeded();
  });
});

test("a spawned scraper run shows the worker busy, not offline", async ({ page }) => {
  await openCompetitors(page, health("scan_running", {
    queue: queue({ scraperRunning: 1 }),
  }), 503);
  const badge = page.getByTestId("system-status-badge");
  // displayStateOf normalises `scan_running` to the shared `busy` state.
  await expect(badge).toHaveAttribute("data-status", "busy");
  await expect(badge).toContainText("WORKER BUSY");
  await expect(badge).not.toContainText("SYSTEM OFFLINE");
  await shotAtAllViewports(page, "on-demand-status", "scan-running", async () => {
    await badge.scrollIntoViewIfNeeded();
  });
});

test("flag off keeps the old offline banner", async ({ page }) => {
  const body = health("problem");
  delete body.onDemandWorker;
  delete body.displayState;
  delete body.queue;
  await openCompetitors(page, body, 503);
  const badge = page.getByTestId("system-status-badge");
  await expect(badge).toHaveAttribute("data-status", "problem");
  await expect(badge).toContainText("SYSTEM OFFLINE");
  await expect(badge).not.toContainText("Standby: starts automatically");
});
