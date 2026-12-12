/**
 * Monthly Social Report: the Dashboard and Social KPI entry points, the dialog states,
 * and the real PDF download.
 *
 * The API is mocked (fake Supabase rules: no live storage). The downloaded PDF is a real
 * file built by the real Python builder from TEST fixtures, then checked with the PDF
 * layout lint (margins, footer, overlapping text) and rendered to PNG pages as evidence.
 */
import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { shot } from "./support/shots.mjs";
import { lastFullMonth, reportMonthLabel, reportMonthOptions, colomboMonthOf } from "../src/lib/socialReports.js";

const json = (body, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 820, height: 1000 }, { width: 390, height: 844 }];

const BACKEND = path.resolve("..", "backend");
const OUT_DIR = path.resolve("test-results", "social-report-pdf");
const PDF_FILE = path.join(OUT_DIR, "social-report.pdf");
const PYTHON = process.env.PYTHON || "python";

// A real HTTP server for the PDF, like the presigned storage URL in production: a download
// started from a new tab is not interceptable by page.route, so it must be a real URL.
let pdfServer = null;
let pdfUrl = "";
let pdfBuilt = false;
test.beforeAll(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  try {
    execFileSync(PYTHON, ["scripts/social_report_fixture.py", "build", PDF_FILE, "--commentary"], { cwd: BACKEND, stdio: "pipe" });
    pdfBuilt = fs.existsSync(PDF_FILE);
  } catch {
    pdfBuilt = false;
  }
  if (!pdfBuilt) return;
  pdfServer = http.createServer((request, response) => {
    response.writeHead(200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="social-report-${lastFullMonth()}.pdf"`,
      "Access-Control-Allow-Origin": "*",
    });
    response.end(fs.readFileSync(PDF_FILE));
  });
  await new Promise((resolve) => pdfServer.listen(0, "127.0.0.1", resolve));
  pdfUrl = `http://127.0.0.1:${pdfServer.address().port}/social-report.pdf`;
});
test.afterAll(async () => {
  if (pdfServer) await new Promise((resolve) => pdfServer.close(resolve));
});

const dashboard = {
  videosAnalyzed: 57, mustFixRate: "41.9%", avgQcScore: "14%", calibrationMape: "--", linkedCount: 0, checkpointCount: 0,
  presenters: [], leaderboard: { rows: [], total: 0, accounts: 0, metric: "followers" }, asOf: "2026-12-10T00:00:00Z", recentReports: [],
};

async function mockDashboard(page) {
  await installApiMocks(page);
  await page.route("**/api/product-intel/dashboard", (route) => route.fulfill(json({ available: false })));
  await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (route) => route.fulfill(json({ windows: { "7": [], "30": [] }, postsWithHistory: 0 })));
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json(dashboard)));
}

/**
 * A small stateful reports API. `script` is the list of statuses a freshly queued report
 * walks through on each GET (queued -> running -> completed).
 */
async function mockReportsApi(page, opts = {}) {
  const state = {
    rows: opts.rows ? [...opts.rows] : [],
    posts: [],
    gets: 0,
    failing: Boolean(opts.listFailsFirst),
    walk: opts.walk || ["queued", "running", "completed"],
    step: 0,
  };
  const view = (row) => ({
    id: row.id, month: row.month, monthLabel: reportMonthLabel(row.month), status: row.status,
    statusLabel: { queued: "Waiting for the worker", running: "Building the report", completed: "Ready", failed: "Failed" }[row.status],
    hasPdf: row.status === "completed", narrativeStatus: row.narrativeStatus || "ok", createdAt: row.createdAt,
    error: row.status === "failed" ? (row.error || "The report could not be built") : null,
  });
  await page.route(/\/api\/competitors\/kpi\/reports(\?.*)?$/, async (route) => {
    const method = route.request().method();
    if (method === "GET") {
      state.gets += 1;
      if (opts.unavailable) return route.fulfill(json({ reports: [], unavailable: true }));
      if (state.failing) return route.fulfill(json({ error: "Internal server error" }, 500));
      const active = state.rows.find((row) => ["queued", "running", "completed", "failed"].includes(row.status) && row.walking);
      if (active && state.gets > 1) {
        state.step = Math.min(state.step + 1, state.walk.length - 1);
        active.status = state.walk[state.step];
      }
      return route.fulfill(json({ reports: state.rows.map(view), unavailable: false }));
    }
    const body = JSON.parse(route.request().postData() || "{}");
    state.posts.push(body);
    if (opts.postFails) return route.fulfill(json({ error: "The report could not start because the worker is unavailable. Please try again in a minute." }, 503));
    const row = { id: `00000000-0000-4000-8000-00000000000${state.rows.length + 1}`, month: body.month, status: "queued", createdAt: new Date().toISOString(), walking: true };
    state.rows.unshift(row);
    state.step = 0;
    return route.fulfill(json({ report: view(row) }));
  });
  await page.route(/\/api\/competitors\/kpi\/reports\/[^/]+\/pdf$/, (route) => route.fulfill(json({
    pdfAvailable: true, url: pdfUrl, downloadName: `social-report-${state.rows[0]?.month || "x"}.pdf`,
  })));
  return state;
}

const noHorizontalScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2);

test.describe("Dashboard entry point", () => {
  for (const viewport of VIEWPORTS) {
    test(`Generate Report sits beside Analyze Video without crowding at ${viewport.width}px`, async ({ page }) => {
      const errors = watchErrors(page);
      await page.setViewportSize(viewport);
      await mockDashboard(page);
      await mockReportsApi(page);
      await page.goto("/");

      const generate = page.getByTestId("social-report-open");
      const analyze = page.getByRole("link", { name: /Analyze Video/ });
      await expect(generate).toBeVisible();
      await expect(analyze).toBeVisible();

      const a = await generate.boundingBox();
      const b = await analyze.boundingBox();
      expect(a.height, "same height as Analyze Video").toBeGreaterThanOrEqual(b.height - 6);
      const overlap = !(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y);
      expect(overlap, "buttons do not overlap").toBe(false);
      expect(a.x + a.width).toBeLessThanOrEqual(viewport.width);
      expect(b.x + b.width).toBeLessThanOrEqual(viewport.width);
      if (viewport.width >= 820) {
        expect(Math.abs(a.y - b.y), "buttons share a row").toBeLessThan(8);
        expect(a.x, "Generate Report is left of Analyze Video").toBeLessThan(b.x);
      }
      expect(await noHorizontalScroll(page), "no horizontal page scroll").toBe(true);
      await shot(page, "social-report", "dashboard-header");
      await assertNoErrors(errors, "the Dashboard");
    });
  }
});

test.describe("Report dialog", () => {
  test("empty state, default month, then build -> ready -> real PDF download", async ({ page }) => {
    test.skip(!pdfBuilt, "python could not build the fixture PDF here");
    test.setTimeout(90_000);
    const errors = watchErrors(page);
    await mockDashboard(page);
    const api = await mockReportsApi(page);
    await page.goto("/");
    await page.getByTestId("social-report-open").click();

    const dialog = page.getByTestId("social-report-dialog");
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId("social-report-empty")).toBeVisible();
    await expect(page.getByTestId("social-report-month")).toHaveValue(lastFullMonth());
    const options = await page.getByTestId("social-report-month").locator("option").allTextContents();
    expect(options).toHaveLength(reportMonthOptions().length);
    expect(options[0]).toContain("(month in progress)");
    expect(options.slice(1).join(" ")).not.toContain("in progress");
    await shot(page, "social-report", "dialog-empty");

    await page.getByTestId("social-report-generate").click();
    await expect(page.getByTestId("social-report-status")).toContainText(/Waiting for the worker|Building the report|Starting/);
    expect(api.posts).toEqual([{ month: lastFullMonth() }]);
    await expect(page.getByTestId("social-report-generate")).toBeDisabled();
    await shot(page, "social-report", "dialog-building");

    await expect(page.getByTestId("social-report-status")).toContainText("Ready", { timeout: 25_000 });
    const item = page.getByTestId("social-report-item").first();
    await expect(item).toHaveAttribute("data-status", "completed");
    await expect(page.getByTestId("social-report-generate")).toHaveText(/Generate again/);
    await shot(page, "social-report", "dialog-ready");

    const downloadPromise = page.waitForEvent("download");
    await page.getByTestId("social-report-download").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(`social-report-${lastFullMonth()}.pdf`);
    const saved = path.join(OUT_DIR, "downloaded.pdf");
    await download.saveAs(saved);
    const bytes = fs.readFileSync(saved);
    expect(bytes.subarray(0, 4).toString()).toBe("%PDF");
    expect(bytes.length).toBeGreaterThan(20_000);

    // The downloaded file passes the layout lint and renders to pages for review.
    const lint = execFileSync(PYTHON, ["scripts/social_report_fixture.py", "lint", saved], { cwd: BACKEND, stdio: "pipe" }).toString();
    expect(JSON.parse(lint), "PDF layout problems").toEqual([]);
    execFileSync(PYTHON, ["scripts/social_report_fixture.py", "png", saved, path.join(OUT_DIR, "pages")], { cwd: BACKEND, stdio: "pipe" });
    expect(fs.readdirSync(path.join(OUT_DIR, "pages")).length).toBeGreaterThanOrEqual(12);
    await assertNoErrors(errors, "the report dialog");
  });

  test("a failed build shows its reason and can be retried", async ({ page }) => {
    const errors = watchErrors(page);
    await mockDashboard(page);
    await mockReportsApi(page, {
      rows: [{ id: "00000000-0000-4000-8000-0000000000aa", month: lastFullMonth(), status: "failed", error: "PDF storage is not configured", createdAt: new Date().toISOString() }],
    });
    await page.goto("/");
    await page.getByTestId("social-report-open").click();
    const item = page.getByTestId("social-report-item").first();
    await expect(item).toHaveAttribute("data-status", "failed");
    await expect(item).toContainText("PDF storage is not configured");
    await expect(page.getByTestId("social-report-download")).toHaveCount(0);
    await expect(page.getByTestId("social-report-generate")).toBeEnabled();
    await expect(page.getByTestId("social-report-generate")).toHaveText(/Generate again/);
    await shot(page, "social-report", "dialog-failed");
    await assertNoErrors(errors, "the failed state");
  });

  test("a worker that cannot start is explained, not hidden", async ({ page }) => {
    const errors = watchErrors(page);
    await mockDashboard(page);
    await mockReportsApi(page, { postFails: true });
    await page.goto("/");
    await page.getByTestId("social-report-open").click();
    await page.getByTestId("social-report-generate").click();
    await expect(page.getByTestId("social-report-action-error")).toContainText("worker is unavailable");
    await expect(page.getByTestId("social-report-generate")).toBeEnabled();
    await assertNoErrors(errors.filter((e) => !/503/.test(e)), "the worker error");
  });

  test("before migration 067 the dialog says so and cannot start a build", async ({ page }) => {
    const errors = watchErrors(page);
    await mockDashboard(page);
    await mockReportsApi(page, { unavailable: true });
    await page.goto("/");
    await page.getByTestId("social-report-open").click();
    await expect(page.getByTestId("social-report-unavailable")).toContainText("migration");
    await expect(page.getByTestId("social-report-generate")).toBeDisabled();
    await expect(page.getByTestId("social-report-empty")).toHaveCount(0);
    await assertNoErrors(errors, "the unavailable state");
  });

  test("a list that fails to load shows an error with a working retry", async ({ page }) => {
    await mockDashboard(page);
    const api = await mockReportsApi(page, { listFailsFirst: true });
    await page.goto("/");
    await page.getByTestId("social-report-open").click();
    await expect(page.getByTestId("social-report-load-error")).toBeVisible();
    api.failing = false;
    await page.getByTestId("social-report-load-error").getByRole("button", { name: "Retry" }).click();
    await expect(page.getByTestId("social-report-load-error")).toHaveCount(0);
    await expect(page.getByTestId("social-report-empty")).toBeVisible();
  });

  test("Escape and the close button dismiss the dialog; focus starts on Close", async ({ page }) => {
    await mockDashboard(page);
    await mockReportsApi(page);
    await page.goto("/");
    await page.getByTestId("social-report-open").click();
    await expect(page.getByRole("button", { name: "Close" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("social-report-dialog")).toHaveCount(0);
    await page.getByTestId("social-report-open").click();
    await page.getByRole("button", { name: "Close" }).click();
    await expect(page.getByTestId("social-report-dialog")).toHaveCount(0);
  });

  test("the current month is flagged as in progress when chosen", async ({ page }) => {
    await mockDashboard(page);
    await mockReportsApi(page);
    await page.goto("/");
    await page.getByTestId("social-report-open").click();
    await expect(page.getByTestId("social-report-progress-note")).toHaveCount(0);
    await page.getByTestId("social-report-month").selectOption(colomboMonthOf());
    await expect(page.getByTestId("social-report-progress-note")).toContainText("not finished");
  });

  for (const viewport of VIEWPORTS) {
    test(`the dialog fits the screen at ${viewport.width}px`, async ({ page }) => {
      const errors = watchErrors(page);
      await page.setViewportSize(viewport);
      await mockDashboard(page);
      await mockReportsApi(page, {
        rows: [
          { id: "00000000-0000-4000-8000-0000000000b1", month: lastFullMonth(), status: "completed", createdAt: new Date().toISOString() },
          { id: "00000000-0000-4000-8000-0000000000b2", month: "2026-09", status: "failed", error: "interrupted", createdAt: "2026-10-01T00:00:00Z" },
        ],
      });
      await page.goto("/");
      await page.getByTestId("social-report-open").click();
      const panel = page.getByTestId("social-report-dialog").locator(".srd-panel");
      await expect(panel).toBeVisible();
      const box = await panel.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
      const spill = await panel.evaluate((node) => {
        const outer = node.getBoundingClientRect();
        return [...node.querySelectorAll("*")].filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && (r.right > outer.right + 1 || r.left < outer.left - 1);
        }).length;
      });
      expect(spill, "nothing spills out of the dialog").toBe(0);
      // Nothing may sit on top of the dialog (the stacked sidebar once did on small screens).
      const covered = await page.evaluate(() => {
        const dialog = document.querySelector('[data-testid="social-report-dialog"]');
        const probes = ['[aria-label="Close"]', '[data-testid="social-report-generate"]', '[data-testid="social-report-month"]', '.srd-list'];
        return probes.filter((selector) => {
          const el = dialog.querySelector(selector);
          const r = el.getBoundingClientRect();
          const top = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 10));
          return !top || !dialog.contains(top);
        });
      });
      expect(covered, "elements hidden behind other page parts").toEqual([]);
      for (const button of await panel.getByRole("button").all()) {
        const r = await button.boundingBox();
        if (r) expect(r.height, "tap target height").toBeGreaterThanOrEqual(26);
      }
      await shot(page, "social-report", "dialog-list");
      await assertNoErrors(errors, "the dialog");
    });
  }
});

const kpiResponse = {
  month: "2026-11", months: ["2026-09", "2026-10", "2026-11"], previousMonth: "2026-10", targetPerWeek: 5,
  rows: [], compareRows: [], ownAccounts: 1, importCount: 0, generatedAt: "2026-11-10T00:00:00Z",
};

test.describe("Social KPI entry point", () => {
  for (const viewport of VIEWPORTS) {
    test(`the toolbar button is aligned and works at ${viewport.width}px`, async ({ page }) => {
      const errors = watchErrors(page);
      await page.setViewportSize(viewport);
      await installApiMocks(page, { competitors: [{ id: "c1", name: "Cosmetics.lk", platform: "instagram" }] });
      await mockReportsApi(page);
      await page.route(/\/api\/competitors\/kpi\?.*$/, (route) => route.fulfill(json(kpiResponse)));
      await page.goto("/competitors");
      await page.getByTestId("tab-social-kpi").click();
      await expect(page.getByTestId("social-kpi")).toBeVisible();

      const button = page.getByTestId("social-report-open");
      const importButton = page.getByTestId("kpi-import-open");
      await expect(button).toBeVisible();
      const a = await button.boundingBox();
      const b = await importButton.boundingBox();
      const overlap = !(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y);
      expect(overlap, "does not overlap Import CSV").toBe(false);
      expect(a.x + a.width).toBeLessThanOrEqual(viewport.width);
      expect(Math.abs(a.height - b.height), "same height as its neighbours").toBeLessThan(4);
      expect(await noHorizontalScroll(page)).toBe(true);
      await shot(page, "social-report", "social-kpi-toolbar");

      await button.click();
      await expect(page.getByTestId("social-report-dialog")).toBeVisible();
      await expect(page.getByTestId("social-report-empty")).toBeVisible();
      await assertNoErrors(errors, "the Social KPI tab");
    });
  }
});
