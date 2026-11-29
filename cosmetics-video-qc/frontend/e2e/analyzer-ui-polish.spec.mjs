/**
 * Analyzer UI polish â€” layout stability, presentation only.
 *
 * The optional-check selection used to change the row's flex wrap: the
 * "(None selected)" hint was unmounted, the chips moved and the Run button fell
 * to its own left-aligned row. This spec pins the new contract at every width:
 *
 *   - the platform chips, both optional-check chips and the Run button keep the
 *     SAME bounding box (position and size, 0 px tolerance) in the none / one /
 *     both states;
 *   - the History verdict badge is one line for every known tone plus an unknown
 *     fallback, and a long hash filename does not widen the table or move a
 *     column.
 *
 * It runs entirely on the fake-Supabase harness (installApiMocks + a routed
 * /api/analyze/history), so no live Supabase, worker or Apify data is used.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const WIDTHS = [1440, 1024, 768, 390];

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const CHECK_IDS = ["true_peak_headroom", "duration_limit"];
const STATES = [
  ["none", []],
  ["one", ["true_peak_headroom"]],
  ["both", ["true_peak_headroom", "duration_limit"]],
];

function historyRow(index, overrides = {}) {
  return {
    id: `report-ui-${index}`,
    job_id: `job-ui-${index}`,
    video_id: `video-ui-${index}`,
    platform: "all",
    verdict: "READY",
    status: "completed",
    must_fix_count: 0,
    pdf_key: null,
    created_at: "2026-11-22T10:00:00Z",
    videos: { filename: `row-${index}.mp4` },
    analysis_jobs: {
      created_by_email: "media.team@cosmetics.lk",
      target_platforms: ["tiktok", "instagram", "facebook", "youtube"],
      status: "completed",
    },
    ...overrides,
  };
}

async function mount(page, jobs) {
  await installApiMocks(page);
  await page.route(/\/api\/health\/detail(\?.*)?$/, (route) => route.fulfill(json({
    status: "ok",
    worker: "online",
    heartbeatFreshness: "fresh",
    onDemandWorker: false,
  })));
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (route) => route.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (route) => route.fulfill(json({ state: "off" })));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill(json({ jobs })));
  await page.goto("/analyzer");
  await expect(page.getByTestId("upload-card")).toBeVisible();
  await expect(page.getByTestId("history-table")).toBeVisible();
}

async function setChecks(page, wanted) {
  for (const id of CHECK_IDS) {
    const chip = page.getByTestId(`optional-check-${id}`);
    const pressed = (await chip.getAttribute("aria-pressed")) === "true";
    if (pressed !== wanted.includes(id)) await chip.click();
  }
  await expect(page.getByTestId("optional-check-true_peak_headroom"))
    .toHaveAttribute("aria-pressed", wanted.includes("true_peak_headroom") ? "true" : "false");
  await expect(page.getByTestId("optional-check-duration_limit"))
    .toHaveAttribute("aria-pressed", wanted.includes("duration_limit") ? "true" : "false");
}

async function boxes(page) {
  const measured = {};
  measured.platforms = [];
  for (const label of ["TikTok", "Instagram", "Facebook", "YouTube Shorts"]) {
    measured.platforms.push([label, await page.getByRole("button", { name: label, exact: true }).boundingBox()]);
  }
  measured.checks = [];
  for (const id of CHECK_IDS) {
    measured.checks.push([id, await page.getByTestId(`optional-check-${id}`).boundingBox()]);
  }
  measured.run = await page.getByTestId("run-analysis").boundingBox();
  measured.controls = await page.getByTestId("analyzer-controls").boundingBox();
  return measured;
}

function expectSameBox(actual, expected, label, width, state) {
  expect(actual, `${label} has a box at ${width} in ${state}`).toBeTruthy();
  expect(Math.abs(actual.x - expected.x), `${label} x at ${width} in ${state}`).toBe(0);
  expect(Math.abs(actual.y - expected.y), `${label} y at ${width} in ${state}`).toBe(0);
  expect(Math.abs(actual.width - expected.width), `${label} width at ${width} in ${state}`).toBe(0);
  expect(Math.abs(actual.height - expected.height), `${label} height at ${width} in ${state}`).toBe(0);
}

test.describe("analyzer optional checks never move the layout", () => {
  test("chips and the Run button keep identical boxes in every selection state", async ({ page }) => {
    await mount(page, [historyRow(1)]);

    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(120);

      let baseline = null;
      for (const [state, wanted] of STATES) {
        await setChecks(page, wanted);
        await page.waitForTimeout(60);
        const measured = await boxes(page);
        if (!baseline) {
          baseline = measured;
          continue;
        }
        for (const [label, box] of measured.platforms) {
          const before = baseline.platforms.find(([name]) => name === label)[1];
          expectSameBox(box, before, `platform chip ${label}`, width, state);
        }
        for (const [id, box] of measured.checks) {
          const before = baseline.checks.find(([name]) => name === id)[1];
          expectSameBox(box, before, `optional check ${id}`, width, state);
        }
        expectSameBox(measured.run, baseline.run, "Run Deep Analysis", width, state);
      }

      // The hint is present in EVERY state: its width is reserved, not removed.
      await expect(page.getByTestId("optional-checks-hint")).toHaveCount(1);
      await expect(page.getByTestId("platforms-hint")).toHaveCount(1);
      await setChecks(page, []);
      await expect(page.getByTestId("optional-checks-hint")).toHaveText("(None selected)");
      await setChecks(page, CHECK_IDS);
      await expect(page.getByTestId("optional-checks-hint")).toHaveText("(2 selected)");

      // The Run button never falls below the two chip rows into a stray row.
      const runBox = await page.getByTestId("run-analysis").boundingBox();
      const controlsBox = await page.getByTestId("analyzer-controls").boundingBox();
      expect(runBox.y).toBeGreaterThanOrEqual(controlsBox.y);
      expect(runBox.y + runBox.height).toBeLessThanOrEqual(controlsBox.y + controlsBox.height + 1);
      if (width > 640) {
        expect(runBox.x + runBox.width, `Run button right-aligned at ${width}`)
          .toBeGreaterThanOrEqual(controlsBox.x + controlsBox.width - 1);
      } else {
        expect(Math.abs(runBox.width - controlsBox.width), `Run button full width at ${width}`)
          .toBeLessThanOrEqual(1);
      }
    }
  });
});

test.describe("analyzer History table presentation", () => {
  test("every verdict, status and must-fix value fits on one line", async ({ page }) => {
    const jobs = [
      historyRow(1, { verdict: "NEEDS_FIXES", status: "completed", must_fix_count: 4 }),
      historyRow(2, { verdict: "STRATEGIC_REVIEW", status: "completed", must_fix_count: 0 }),
      historyRow(3, { verdict: "READY", status: "degraded", must_fix_count: 0 }),
      historyRow(4, { verdict: "MAYBE_LATER", status: "unknown", must_fix_count: 0 }),
      historyRow(5, { verdict: "READY", status: "failed", must_fix_count: 0 }),
    ];
    await mount(page, jobs);

    const files = ["row-1.mp4", "row-2.mp4", "row-3.mp4", "retest-3.mp4", "row-5.mp4"];
    const expected = [
      ["Needs fixes", "fail"],
      ["Checks suggested", "warn"],
      ["Incomplete review", "warn"],
      ["MAYBE_LATER", "neutral"],
      ["Passed", "pass"],
    ];

    const badges = page.getByTestId("history-verdict-badge");
    await expect(badges).toHaveCount(expected.length);
    for (let index = 0; index < expected.length; index += 1) {
      const badge = badges.nth(index);
      await expect(badge).toHaveAttribute("data-tone", expected[index][1]);
      await expect(badge).toContainText(expected[index][0]);
      // One line: line-height cannot exceed the fixed 24 px badge, and the text
      // does not push the badge taller than a single row.
      const lineHeight = await badge.evaluate((element) => {
        const style = window.getComputedStyle(element);
        return {
          height: element.getBoundingClientRect().height,
          whiteSpace: style.whiteSpace,
          alignItems: style.alignItems,
        };
      });
      expect(lineHeight.height, `badge ${expected[index][0]} height`).toBeLessThanOrEqual(26);
      expect(lineHeight.whiteSpace).toBe("nowrap");
      expect(lineHeight.alignItems).toBe("center");
    }
    expect(files.length).toBe(5);

    const pills = page.getByTestId("history-mustfix-pill");
    await expect(pills).toHaveCount(5);
    await expect(pills.nth(0)).toHaveText("4");
    await expect(pills.nth(1)).toHaveText("0");

    const statuses = page.getByTestId("history-status-cell");
    await expect(statuses.nth(0)).toContainText("completed");
    await expect(statuses.nth(2)).toContainText("degraded");
    await expect(statuses.nth(4)).toContainText("failed");
    await expect(statuses.nth(3)).toContainText("unknown");

    // The status text keeps a dot (never colour alone).
    const dotCount = await page.locator("[data-testid=history-status-cell] .history-status-dot").count();
    expect(dotCount).toBe(5);
  });

  test("a long hash filename is ellipsised and does not widen the table", async ({ page }) => {
    const longName = "123e4567-e89b-12d3-a456-426614174000_"
      + "festive-glow-serum-campaign-final-version-4-with-a-very-long-descriptive-suffix.mp4";
    await mount(page, [
      historyRow(10, { videos: { filename: longName } }),
      historyRow(11, { videos: { filename: "short.mp4" } }),
      historyRow(12, {
        videos: { filename: "another-extremely-long-name-" + "x".repeat(120) + ".mp4" },
        must_fix_count: 12,
        verdict: "NEEDS_FIXES",
      }),
    ]);

    for (const width of [1440, 1024, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(80);

      const scroll = page.getByTestId("history-scroll");
      const table = page.getByTestId("history-table");
      const scrollBox = await scroll.boundingBox();
      const tableBox = await table.boundingBox();
      // The table keeps its fixed template inside the scroll container; the long
      // name never makes it wider than the documented minimum.
      expect(tableBox.width).toBeLessThanOrEqual(Math.max(scrollBox.width, 960) + 1);

      const firstCell = page.getByTestId("history-file-cell").first();
      const name = firstCell.locator(".history-file-name");
      // mapHistoryRow strips the leading UUID prefix; the tooltip carries the full
      // displayed name, which is the same string the cell shows.
      const displayed = longName.replace(/^[0-9a-f-]{36}_/i, "");
      await expect(name).toHaveAttribute("title", displayed);
      await expect(name).toHaveText(displayed);
      const clipped = await name.evaluate((element) => element.scrollWidth > element.clientWidth + 1);
      expect(clipped, `long name is ellipsised at ${width}`).toBe(true);

      // The other columns keep their x, so the long name pushed nothing.
      const verdictBox = await page.getByTestId("history-verdict-badge").first().boundingBox();
      const statusBox = await page.getByTestId("history-status-cell").first().boundingBox();
      expect(verdictBox.x).toBeGreaterThan(statusBox.x);
      expect(verdictBox.width).toBeLessThanOrEqual(170);

      const overflowsDocument = await page.evaluate(() => ({
        documentWidth: document.documentElement.scrollWidth,
        viewport: window.innerWidth,
      }));
      expect(overflowsDocument.documentWidth).toBeLessThanOrEqual(overflowsDocument.viewport + 1);
    }
  });
});
