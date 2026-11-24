import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { POSTS_RESPONSE } from "./support/fixtures.mjs";
import { shotAtAllViewports } from "./support/shots.mjs";

const NOW = "2026-11-12T03:00:00.000Z";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

function competitorPosts(onDemandWorker, queued) {
  return {
    ...POSTS_RESPONSE,
    onDemandWorker,
    status: queued ? "QUEUED" : "STANDBY",
    scan: queued
      ? { ...POSTS_RESPONSE.scan, status: "queued", startedAt: NOW, results: [] }
      : POSTS_RESPONSE.scan,
  };
}

async function installAnalyzerMocks(page, onDemandWorker) {
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "qc_active_job",
      JSON.stringify({ jobId: "job-wake", platforms: ["tiktok"] }),
    );
  });
  await page.route(/\/api\/analyze\/job-wake\/status(\?.*)?$/, (route) => route.fulfill(json({
    status: "queued",
    currentStage: "queued",
    progressPct: 0,
    createdAt: NOW,
    onDemandWorker,
    targetPlatforms: ["tiktok"],
  })));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill(json({ jobs: [] })));
  // RUN 8: the shared live banner polls this; keep the team list empty here.
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (route) => route.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (route) => route.fulfill(json({ state: "off" })));
  await page.route(/\/api\/health\/detail(\?.*)?$/, (route) => route.fulfill(json({
    status: "ok",
    worker: "online",
    heartbeatFreshness: "fresh",
    workerKind: "fly",
    busy: false,
    checks: {},
  })));
}

test("the scrape dialog opens on 7 days, sends the chosen window and cancels silently", async ({ page }) => {
  const bodies = [];
  await installApiMocks(page, { posts: competitorPosts(false, false) });
  await page.route("**/api/competitors", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    bodies.push(route.request().postDataJSON());
    return route.fulfill(json({
      success: true,
      runId: "run-1",
      status: "QUEUED",
      launched: { launched: true },
    }));
  });

  await page.goto("/competitors");
  await expect(page.getByText("New turmeric glow serum for the festive season")).toBeVisible();
  await expect(page.getByTestId("scan-trends-now")).toBeVisible();
  await page.getByTestId("scan-trends-now").click();
  await expect(page.getByTestId("scrape-window-dialog")).toBeVisible();
  await expect(page.getByTestId("scrape-window-7")).toBeChecked();
  await shotAtAllViewports(page, "on-demand", "scrape-dialog");
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.getByTestId("scrape-window-14").check();
  await page.getByTestId("scrape-window-confirm").click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0]).toEqual({ days: 14 });

  await page.getByTestId("scan-trends-now").click();
  await expect(page.getByTestId("scrape-window-dialog")).toBeVisible();
  await page.getByTestId("scrape-window-cancel").click();
  await expect(page.getByTestId("scrape-window-dialog")).toHaveCount(0);
  await page.waitForTimeout(250);
  expect(bodies.length).toBe(1);
});

test("the API rejects a scrape window that is not 7, 14 or 30", async ({ page }) => {
  await page.goto("/competitors");
  const response = await page.request.post("/api/competitors", { data: { days: 9 } });
  expect(response.status()).toBe(400);
  const body = await response.json();
  expect(body.error).toContain("7, 14 or 30");
});

test("the analyzer starting note appears after 10 seconds only when the flag is on", async ({ page }) => {
  const errors = watchErrors(page);
  await page.clock.install({ time: new Date(NOW) });
  await installAnalyzerMocks(page, true);
  await page.goto("/analyzer");
  await expect(page.getByText(/Active Analysis in Progress/)).toBeVisible();
  await expect(page.getByTestId("starting-note")).toHaveCount(0);
  await page.clock.fastForward(10_500);
  await expect(page.getByTestId("starting-note")).toContainText(
    "Starting the analyzer… this can take up to a minute.",
  );
  await shotAtAllViewports(page, "on-demand", "analyzer-starting-note", async () => {
    await page.getByTestId("starting-note").scrollIntoViewIfNeeded();
  });
  await assertNoErrors(errors);
});

test("the analyzer shows no starting note when the flag is off", async ({ page }) => {
  await page.clock.install({ time: new Date(NOW) });
  await installAnalyzerMocks(page, false);
  await page.goto("/analyzer");
  await expect(page.getByText(/Active Analysis in Progress/)).toBeVisible();
  await page.clock.fastForward(10_500);
  await expect(page.getByTestId("starting-note")).toHaveCount(0);
});

test("the competitor starting note appears after 10 seconds only when the flag is on", async ({ page }) => {
  const errors = watchErrors(page);
  await page.clock.install({ time: new Date(NOW) });
  await installApiMocks(page, { posts: competitorPosts(true, true) });
  await page.goto("/competitors");
  await expect(page.getByText("QUEUED", { exact: true })).toBeVisible();
  await expect(page.getByTestId("starting-note")).toHaveCount(0);
  await page.clock.fastForward(10_500);
  await expect(page.getByTestId("starting-note")).toContainText(
    "Starting the analyzer… this can take up to a minute.",
  );
  await shotAtAllViewports(page, "on-demand", "competitor-starting-note", async () => {
    await page.getByTestId("starting-note").scrollIntoViewIfNeeded();
  });
  await assertNoErrors(errors);
});

test("the competitor shows no starting note when the flag is off", async ({ page }) => {
  await page.clock.install({ time: new Date(NOW) });
  await installApiMocks(page, { posts: competitorPosts(false, true) });
  await page.goto("/competitors");
  await expect(page.getByText("QUEUED", { exact: true })).toBeVisible();
  await page.clock.fastForward(10_500);
  await expect(page.getByTestId("starting-note")).toHaveCount(0);
});

test("an upload still succeeds when the wake hook fails", async ({ page }) => {
  await page.clock.install({ time: new Date(NOW) });
  await page.route(/\/api\/analyze\/job-upload\/status(\?.*)?$/, (route) => route.fulfill(json({
    status: "queued",
    currentStage: "queued",
    progressPct: 0,
    createdAt: NOW,
    onDemandWorker: true,
    targetPlatforms: ["tiktok"],
  })));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill(json({ jobs: [] })));
  // RUN 8: the shared live banner polls this; keep the team list empty here.
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (route) => route.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (route) => route.fulfill(json({ state: "off" })));
  await page.route(/\/api\/health\/detail(\?.*)?$/, (route) => route.fulfill(json({
    status: "ok",
    worker: "online",
    heartbeatFreshness: "fresh",
    workerKind: "fly",
    busy: false,
    checks: {},
  })));
  await page.route(/\/api\/analyze$/, (route) => route.fulfill(json({
    jobId: "job-upload",
    videoId: "video-1",
  })));
  // The presigned PUT is mocked the same way sharedBackend.mjs does it. Without this
  // the page uploads to whatever /api/analyze/upload-url really signs: with storage
  // configured that is the live bucket, and with it unconfigured the upload fails and
  // the analyzer never queues. This test covers the wake hook, not storage.
  await page.route(/\/api\/analyze\/upload-url$/, (route) => route.fulfill(json({
    uploadUrl: "/e2e-upload/video-1",
    jobId: "job-upload",
    videoId: "video-1",
    filename: "clip.mp4",
    path: "uploads/video-1/clip.mp4",
    contentType: "video/mp4",
  })));
  await page.route("**/e2e-upload/**", (route) => route.fulfill({ status: 200, body: "" }));

  await page.goto("/analyzer");
  const chooser = page.waitForEvent("filechooser");
  await page.getByText("Upload Video for Analysis").click();
  await (await chooser).setFiles({
    name: "clip.mp4",
    mimeType: "video/mp4",
    buffer: Buffer.from("fake video"),
  });
  await expect(page.getByText("Selected: clip.mp4")).toBeVisible();
  await page.getByRole("button", { name: /Run Deep Analysis/ }).click();
  await expect(page.getByText(/Active Analysis in Progress/)).toBeVisible();
  await page.clock.fastForward(10_500);
  await expect(page.getByTestId("starting-note")).toBeVisible();
});
