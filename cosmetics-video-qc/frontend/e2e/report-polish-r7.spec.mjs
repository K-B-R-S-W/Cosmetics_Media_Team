/**
 * RUN 7 — report polish. The jade_roller fixture is the owner's 08:34 job:
 * FIX 1 / CHECK 4, a degraded banner, two AI suggestions that merge into one,
 * seven technical-quality metrics and nineteen timeline events.
 *
 * Every /api route is mocked; no backend, database or model is called.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPORT = JSON.parse(
  fs.readFileSync(
    path.join(here, "..", "tests", "fixtures", "report-polish", "jade_roller_api.json"),
    "utf8",
  ),
);
const JOB_ID = REPORT.jobId;
const WIDTHS = [1920, 1440, 1280, 1024, 390];
const METRIC_NAMES = [
  "Bitrate",
  "Compression artifacts",
  "Sharpness",
  "Noise",
  "Exposure",
  "Frame rate",
  "Camera shake",
];

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

async function openReport(page) {
  await page.addInitScript((jobId) => {
    window.localStorage.setItem("qc_active_job", JSON.stringify({ jobId, platforms: ["tiktok"] }));
  }, JOB_ID);
  await page.route(new RegExp(`/api/analyze/${JOB_ID}/status(\\?.*)?$`), (route) => route.fulfill(json({
    status: "completed",
    currentStage: "completed",
    progressPct: 100,
    createdAt: "2026-11-23T03:04:00Z",
    onDemandWorker: false,
    targetPlatforms: ["tiktok"],
  })));
  await page.route(new RegExp(`/api/analyze/${JOB_ID}/report(\\?.*)?$`), (route) => route.fulfill(json(REPORT)));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (route) => route.fulfill(json({ state: "on" })));
  await page.route(/\/api\/health(\?.*)?$/, (route) => route.fulfill(json({
    status: "ok",
    worker: "online",
    heartbeatFreshness: "fresh",
    onDemandWorker: false,
  })));
  await page.route(/\/api\/prediction\/checkpoints(\?.*)?$/, (route) => route.fulfill(json({ success: true, checkpoints: [] })));
  await page.goto("/analyzer");
  await expect(page.getByTestId("overall-verdict")).toBeVisible();
}

async function boxes(locator) {
  const count = await locator.count();
  const out = [];
  for (let index = 0; index < count; index += 1) {
    out.push(await locator.nth(index).boundingBox());
  }
  return out;
}

test("technical quality is an always-open card, not a details block", async ({ page }) => {
  await openReport(page);
  const card = page.getByTestId("technical-quality");

  await expect(card).toBeVisible();
  await expect(card.locator("xpath=ancestor::details")).toHaveCount(0);
  await expect(page.getByText("Technical quality", { exact: true })).toBeVisible();
  await expect(page.getByTestId("technical-quality-count")).toHaveText("7 metrics");
  await expect(page.getByTestId("technical-quality-subtitle")).toContainText("576x1024");
  await expect(page.getByTestId("technical-quality-subtitle")).toContainText("29.29 fps");
  await expect(page.getByTestId("technical-quality-subtitle")).toContainText("measured in 45.6s");
  await expect(page.getByTestId("technical-quality-subtitle")).toContainText("ffprobe + OpenCV, no AI");

  for (const name of METRIC_NAMES) {
    await expect(card.getByText(name, { exact: true })).toBeVisible();
  }
});

test("every metric has exactly one pill and the two neutral pills are explicit", async ({ page }) => {
  await openReport(page);
  const rows = page.getByTestId("quality-metric");
  await expect(rows).toHaveCount(METRIC_NAMES.length);

  for (let index = 0; index < METRIC_NAMES.length; index += 1) {
    await expect(rows.nth(index).getByTestId("quality-metric-pill")).toHaveCount(1);
  }

  const sharpness = rows.filter({ hasText: "Sharpness" });
  await expect(sharpness.getByTestId("quality-metric-pill")).toHaveText("NOT MEASURED");
  const shake = rows.filter({ hasText: "Camera shake" });
  await expect(shake.getByTestId("quality-metric-pill")).toHaveText("NOT RATED");
  await expect(shake.getByTestId("quality-metric-value")).toContainText("0 %");
});

test("pills share one right edge and values share one left edge per grid column", async ({ page }) => {
  await openReport(page);

  const pills = await boxes(page.getByTestId("quality-metric-pill"));
  expect(pills).toHaveLength(METRIC_NAMES.length);
  for (const box of pills) expect(box).toBeTruthy();
  for (const col of [0, 1]) {
    const colRights = pills.filter((_, idx) => idx % 2 === col).map((box) => box.x + box.width);
    expect(Math.max(...colRights) - Math.min(...colRights)).toBeLessThanOrEqual(1);
  }

  const values = await boxes(page.getByTestId("quality-metric-value"));
  expect(values).toHaveLength(METRIC_NAMES.length);
  for (const box of values) expect(box).toBeTruthy();
  for (const col of [0, 1]) {
    const colLefts = values.filter((_, idx) => idx % 2 === col).map((box) => box.x);
    expect(Math.max(...colLefts) - Math.min(...colLefts)).toBeLessThanOrEqual(1);
  }
});

test("technical quality has no horizontal overflow at five widths", async ({ page }) => {
  await openReport(page);

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(120);

    const overflow = await page.evaluate(() => ({
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      viewport: window.innerWidth,
    }));
    expect(overflow.documentWidth, `document overflow at ${width}`).toBeLessThanOrEqual(overflow.viewport + 1);
    expect(overflow.bodyWidth, `body overflow at ${width}`).toBeLessThanOrEqual(overflow.viewport + 1);

    const card = await page.getByTestId("technical-quality").boundingBox();
    expect(card, `technical quality box at ${width}`).toBeTruthy();
    expect(card.x, `card starts inside at ${width}`).toBeGreaterThanOrEqual(-1);
    expect(card.x + card.width, `card ends inside at ${width}`).toBeLessThanOrEqual(width + 1);
  }
});

test("every timeline row shares one description x, badge x and time right edge", async ({ page }) => {
  await openReport(page);
  await page.getByTestId("timeline-summary").click();

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(100);

    const rows = page.getByTestId("video-event-row");
    await expect(rows).toHaveCount(19);

    const badges = await boxes(page.getByTestId("video-event-badge"));
    const descriptions = await boxes(page.getByTestId("video-event-description"));
    const times = await boxes(page.getByTestId("video-event-time"));
    expect(badges).toHaveLength(19);
    expect(descriptions).toHaveLength(19);
    expect(times).toHaveLength(19);

    const badgeLefts = badges.map((box) => box.x);
    expect(Math.max(...badgeLefts) - Math.min(...badgeLefts), `badge x at ${width}`).toBeLessThanOrEqual(1);
    const descriptionLefts = descriptions.map((box) => box.x);
    expect(Math.max(...descriptionLefts) - Math.min(...descriptionLefts), `description x at ${width}`).toBeLessThanOrEqual(1);
    const timeRights = times.map((box) => box.x + box.width);
    expect(Math.max(...timeRights) - Math.min(...timeRights), `time right edge at ${width}`).toBeLessThanOrEqual(1);
  }
});

test("finding cards share their left padding and the timeline badge width", async ({ page }) => {
  await openReport(page);
  await page.getByTestId("timeline-summary").click();

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(100);

    const cards = await boxes(page.getByTestId("finding-card"));
    const titles = await boxes(page.getByTestId("finding-title"));
    expect(cards.length).toBe(5);
    expect(titles.length).toBe(5);
    const paddings = cards.map((card, index) => titles[index].x - card.x);
    expect(Math.max(...paddings) - Math.min(...paddings), `finding padding at ${width}`).toBeLessThanOrEqual(1);

    const badges = await boxes(page.getByTestId("video-event-badge"));
    const widths = badges.map((box) => box.width);
    expect(Math.max(...widths) - Math.min(...widths), `badge width at ${width}`).toBeLessThanOrEqual(1);
  }
});

test("verdict labels and values share their baselines", async ({ page }) => {
  await openReport(page);

  for (const width of [1440, 1280, 1024]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(100);

    const labels = await boxes(page.locator(
      '[data-testid="verdict-fix-label"], [data-testid="verdict-check-label"], [data-testid="verdict-loudness-label"], [data-testid="verdict-export-label"]',
    ));
    const tops = labels.map((box) => box.y);
    expect(Math.max(...tops) - Math.min(...tops), `label y at ${width}`).toBeLessThanOrEqual(1);

    const values = await boxes(page.locator(
      '[data-testid="verdict-fix-count"], [data-testid="verdict-check-count"], [data-testid="verdict-loudness-value"], [data-testid="verdict-export-button"]',
    ));
    const valueTops = values.map((box) => box.y);
    expect(Math.max(...valueTops) - Math.min(...valueTops), `value y at ${width}`).toBeLessThanOrEqual(1);
  }
});

function intersects(first, second) {
  return first.x < second.x + second.width && second.x < first.x + first.width
    && first.y < second.y + second.height && second.y < first.y + first.height;
}

test("stacked cards keep one gap and never touch or overlap", async ({ page }) => {
  await openReport(page);

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(120);

    const ids = [
      "verdict-card",
      "ai-suggestions",
      "findings-card",
      "technical-quality",
      "timeline-card",
      "performance-forecast-card",
    ];
    const measured = [];
    for (const id of ids) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box, `${id} box at ${width}`).toBeTruthy();
      measured.push([id, box]);
    }

    for (let first = 0; first < measured.length; first += 1) {
      for (let second = first + 1; second < measured.length; second += 1) {
        expect(
          intersects(measured[first][1], measured[second][1]),
          `${measured[first][0]} overlaps ${measured[second][0]} at ${width}`,
        ).toBe(false);
      }
    }

    for (const [above, below] of [
      ["findings-card", "technical-quality"],
      ["technical-quality", "timeline-card"],
    ]) {
      const top = measured.find(([id]) => id === above)[1];
      const bottom = measured.find(([id]) => id === below)[1];
      expect(bottom.y - (top.y + top.height), `${above} gap at ${width}`).toBeGreaterThanOrEqual(8);
    }
  }
});

test("after shots", async ({ page }) => {
  const out = path.join(here, "..", "test-results", "report-polish", "after");
  fs.mkdirSync(out, { recursive: true });
  await openReport(page);

  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    for (const [name, testId] of [
      ["verdict-card", "verdict-card"],
      ["ai-suggestions", "ai-suggestions"],
      ["findings", "findings-card"],
      ["technical-quality", "technical-quality"],
      ["timeline", "timeline-card"],
    ]) {
      const locator = page.getByTestId(testId);
      await locator.scrollIntoViewIfNeeded();
      await locator.screenshot({
        path: path.join(out, `${name}-${viewport.width}x${viewport.height}.png`),
        animations: "disabled",
      });
    }
  }
});
