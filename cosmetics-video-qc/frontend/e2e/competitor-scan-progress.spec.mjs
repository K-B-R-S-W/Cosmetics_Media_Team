import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";
import { POSTS_RESPONSE } from "./support/fixtures.mjs";
import { shot, shotAtAllViewports } from "./support/shots.mjs";

function responseWith(overrides = {}) {
  return {
    ...POSTS_RESPONSE,
    ...overrides,
    scan: { ...POSTS_RESPONSE.scan, ...(overrides.scan || {}) },
  };
}

function attachErrorGuards(page) {
  const errors = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
  });
  page.on("response", (res) => {
    if (res.status() >= 400 && !res.url().includes("favicon")) {
      errors.push(`http ${res.status()}: ${res.url()}`);
    }
  });
  return errors;
}

async function openCompetitors(page, response) {
  const errors = attachErrorGuards(page);
  await installApiMocks(page, { posts: response });
  await page.goto("/competitors");
  await expect(page.getByText("New turmeric glow serum for the festive season")).toBeVisible();
  return errors;
}

test("queued and starting states show an indeterminate progress card", async ({ page }) => {
  const errors = await openCompetitors(page, responseWith({
    status: "QUEUED",
    scan: {
      runId: "scan-q",
      status: "queued",
      runType: "competitor_posts",
      startedAt: new Date(Date.now() - 5000).toISOString(),
      progress: { phase: null, done: null, total: null, label: null, updatedAt: null },
    },
  }));

  const card = page.getByTestId("competitor-scan-progress");
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-state", "queued");
  await expect(card).toHaveAttribute("data-indeterminate", "true");
  await expect(page.getByTestId("competitor-scan-phase")).toContainText("Competitor scan queued");
  await expect(page.getByTestId("competitor-scan-elapsed")).toHaveCount(0);
  await expect(page.getByTestId("competitor-scan-percent")).toHaveCount(0);
  await expect(card.locator('[role="progressbar"]')).toHaveAttribute("data-indeterminate", "true");
  expect(errors).toEqual([]);
});

test("starting state with null progress fields falls back to indeterminate without a fake percent", async ({ page }) => {
  const errors = await openCompetitors(page, responseWith({
    status: "RUNNING",
    scan: {
      runId: "scan-null",
      status: "running",
      runType: "competitor_posts",
      startedAt: new Date(Date.now() - 25_000).toISOString(),
      progress: { phase: null, done: null, total: null, label: null, updatedAt: null },
    },
  }));

  const card = page.getByTestId("competitor-scan-progress");
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-state", "starting");
  await expect(card).toHaveAttribute("data-indeterminate", "true");
  await expect(page.getByTestId("competitor-scan-phase")).toContainText("Starting competitor scan");
  await expect(page.getByTestId("competitor-scan-elapsed")).toBeVisible();
  await expect(page.getByTestId("competitor-scan-percent")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("scanning 7 of 17 profiles renders determinate bar, label, count and full width at all viewports", async ({ page }) => {
  const errors = await openCompetitors(page, responseWith({
    status: "RUNNING",
    scan: {
      runId: "scan-7",
      status: "running",
      runType: "competitor_posts",
      startedAt: new Date(Date.now() - 95_000).toISOString(),
      progress: {
        phase: "scanning",
        done: 7,
        total: 17,
        label: "Glow Beauty · Instagram",
        updatedAt: new Date().toISOString(),
      },
    },
  }));

  const card = page.getByTestId("competitor-scan-progress");
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-state", "scanning");
  await expect(card).toHaveAttribute("data-indeterminate", "false");
  await expect(page.getByTestId("competitor-scan-count")).toContainText("Scanned 7 of 17 profiles");
  await expect(page.getByTestId("competitor-scan-detail")).toContainText("Glow Beauty · Instagram");
  await expect(page.getByTestId("competitor-scan-percent")).toHaveText("39%");
  const bar = card.locator('[role="progressbar"]');
  await expect(bar).toHaveAttribute("aria-valuenow", "39");
  await expect(bar).toHaveAttribute("aria-valuemin", "0");
  await expect(bar).toHaveAttribute("aria-valuemax", "100");

  await shotAtAllViewports(page, "competitor-progress", "scanning-7-of-17", async () => {
    await card.scrollIntoViewIfNeeded();
  });
  await page.setViewportSize({ width: 820, height: 900 });
  await card.scrollIntoViewIfNeeded();
  await shot(page, "competitor-progress", "scanning-7-of-17");
  expect(errors).toEqual([]);
});

test("stopping and saving states render honestly", async ({ page }) => {
  const errors = await openCompetitors(page, responseWith({
    status: "RUNNING",
    scan: {
      runId: "scan-stop",
      status: "running",
      runType: "competitor_posts",
      startedAt: new Date(Date.now() - 60_000).toISOString(),
      cancelRequested: true,
      progress: {
        phase: "scanning",
        done: 7,
        total: 17,
        label: "Glow Beauty · Instagram",
        updatedAt: new Date().toISOString(),
      },
    },
  }));

  await expect(page.getByTestId("competitor-scan-phase")).toContainText("Stopping competitor scan");
  await expect(page.getByTestId("stop-scan-state")).toContainText("Stopping after the current profile...");
  await expect(page.getByTestId("competitor-scan-count")).toContainText("Scanned 7 of 17 profiles");
  expect(errors).toEqual([]);

  const savingErrors = await openCompetitors(page, responseWith({
    status: "RUNNING",
    scan: {
      runId: "scan-save",
      status: "running",
      runType: "competitor_posts",
      startedAt: new Date(Date.now() - 180_000).toISOString(),
      progress: {
        phase: "saving",
        done: 17,
        total: 17,
        label: "Glow Beauty · YouTube",
        updatedAt: new Date().toISOString(),
      },
    },
  }));

  await expect(page.getByTestId("competitor-scan-progress")).toHaveAttribute("data-state", "saving");
  await expect(page.getByTestId("competitor-scan-percent")).toHaveText("97%");
  expect(savingErrors).toEqual([]);
});

test("followers refresh variant uses follower-specific title and labels", async ({ page }) => {
  const errors = await openCompetitors(page, responseWith({
    status: "RUNNING",
    scan: {
      runId: "scan-profiles",
      status: "running",
      runType: "competitor_profiles",
      startedAt: new Date(Date.now() - 45_000).toISOString(),
      progress: {
        phase: "scanning",
        done: 7,
        total: 17,
        label: "Spa Ceylon · TikTok",
        updatedAt: new Date().toISOString(),
      },
    },
  }));

  const card = page.getByTestId("competitor-scan-progress");
  await expect(card).toHaveAttribute("data-run-type", "profiles");
  await expect(page.getByTestId("competitor-scan-phase")).toContainText("Refreshing follower counts");
  await expect(card.locator('[data-step="scanning"]')).toContainText("Refreshing followers");
  await expect(page.getByTestId("competitor-scan-count")).toContainText("Refreshed 7 of 17 profiles");
  await expect(page.getByTestId("competitor-scan-detail")).toContainText("Spa Ceylon · TikTok");

  await shotAtAllViewports(page, "competitor-progress", "followers-refresh", async () => {
    await card.scrollIntoViewIfNeeded();
  });
  expect(errors).toEqual([]);
});

test("worker-stopped hint shows when run outlives its hard deadline", async ({ page }) => {
  const errors = await openCompetitors(page, responseWith({
    status: "RUNNING",
    scan: {
      runId: "scan-stalled",
      status: "running",
      runType: "competitor_posts",
      startedAt: new Date(Date.now() - 3700_000).toISOString(),
      workerStalled: true,
      progress: {
        phase: "scanning",
        done: 5,
        total: 17,
        label: "Glow Beauty · Facebook",
        updatedAt: new Date(Date.now() - 1200_000).toISOString(),
      },
    },
  }));

  const card = page.getByTestId("competitor-scan-progress");
  await expect(page.getByTestId("competitor-scan-stalled")).toContainText(
    "The worker stopped before finishing - this scan will be closed automatically.",
  );

  await shotAtAllViewports(page, "competitor-progress", "worker-stalled", async () => {
    await card.scrollIntoViewIfNeeded();
  });
  expect(errors).toEqual([]);
});
