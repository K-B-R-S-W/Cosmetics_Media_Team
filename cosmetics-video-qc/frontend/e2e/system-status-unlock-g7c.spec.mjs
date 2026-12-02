import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const NOW = "2026-11-13T04:00:00.000Z";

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

const STATES = [
  {
    name: "online",
    displayState: "online",
    status: 200,
    body: health("online", {
      status: "ok",
      reason: "ready",
      worker: "online",
      heartbeatFreshness: "fresh",
    }),
  },
  { name: "standby", displayState: "standby", status: 503, body: health("standby") },
  {
    // The API's raw state is `starting`; displayStateOf renders it as `waking`.
    name: "waking",
    displayState: "waking",
    status: 503,
    body: health("starting", {
      queue: queue({ analysisQueued: 1, oldestQueuedAt: NOW, queuedAgeSec: 12 }),
    }),
  },
  {
    name: "problem",
    displayState: "problem",
    status: 503,
    body: health("problem", {
      queue: queue({ analysisQueued: 1, oldestQueuedAt: NOW, queuedAgeSec: 120 }),
    }),
  },
];

async function openBadge(page, state) {
  await page.addInitScript(() => {
    window.__qcAdminUnlockEvents = [];
    window.addEventListener("qc-admin-unlocked", (event) => {
      window.__qcAdminUnlockEvents.push(event.detail);
    });
  });
  await installApiMocks(page);
  await page.route("**/api/health/detail", (route) => route.fulfill({
    status: state.status,
    contentType: "application/json",
    body: JSON.stringify(state.body),
  }));
  await page.goto("/competitors");
  const badge = page.getByTestId("system-status-badge");
  await expect(badge).toBeVisible();
  await expect(badge).toHaveAttribute("data-status", state.displayState);
  return page.getByTestId("system-status-label");
}

for (const state of STATES) {
  test(`five clicks on the status label unlock admin in ${state.name}`, async ({ page }) => {
    const label = await openBadge(page, state);
    for (let click = 0; click < 5; click += 1) {
      await label.click();
    }

    await expect(page.getByText("Admin Mode Unlocked")).toBeVisible();
    const result = await page.evaluate(() => ({
      count: window.__qcAdminUnlockEvents.length,
      detail: window.__qcAdminUnlockEvents[0],
      unlocked: window.__qc_admin_unlocked,
    }));
    expect(result.count).toBe(1);
    expect(result.detail).toEqual({ unlocked: true });
    expect(result.unlocked).toBe(true);
  });

  test(`four clicks on the status label do not unlock admin in ${state.name}`, async ({ page }) => {
    const label = await openBadge(page, state);
    for (let click = 0; click < 4; click += 1) {
      await label.click();
    }

    const result = await page.evaluate(() => ({
      count: window.__qcAdminUnlockEvents.length,
      unlocked: window.__qc_admin_unlocked,
    }));
    expect(result.count).toBe(0);
    expect(result.unlocked).toBeUndefined();
    await expect(page.getByText("Admin Mode Unlocked")).toHaveCount(0);
  });
}
