/**
 * RUN 8 — shared live view for the whole team.
 *
 * Two real sign-ins (A = e2e/media, B = b/media) run in separate browser
 * contexts against one shared in-memory backend, so "everyone sees the same
 * thing" is proven rather than assumed. No auth bypass: both sessions go
 * through the real /login page and the fake GoTrue provider.
 */
import { test, expect } from "@playwright/test";
import path from "node:path";
import { E2E_USER, E2E_USER_B } from "./support/fakeSupabase.mjs";
import { createSharedBackend, installSharedBackend } from "./support/sharedBackend.mjs";

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || "http://127.0.0.1:3100";
const STATE_A = path.join(".auth", "state.json");
const STATE_B = path.join(".auth", "state-b.json");
const NOW = Date.parse("2026-11-23T09:00:00Z");

const VIEWPORTS = [
  { width: 1920, height: 1080 },
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];

async function openAnalyzer(browser, backend, identity, storageState, { routeJobs = null } = {}) {
  const context = await browser.newContext({
    baseURL: BASE_URL,
    storageState,
    viewport: { width: 1440, height: 900 },
  });
  await installSharedBackend(context, backend, identity);
  const page = await context.newPage();
  await page.clock.install({ time: new Date(NOW) });
  if (routeJobs) {
    await page.route(/\/api\/analyze\/active(\?.*)?$/, (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ jobs: routeJobs() }),
    }));
  }
  await page.goto("/analyzer");
  await expect(page.getByTestId("upload-card")).toBeVisible();
  return { context, page };
}

async function uploadAndRun(page, filename) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId("upload-dropzone").click();
  await (await chooser).setFiles({
    name: filename,
    mimeType: "video/mp4",
    buffer: Buffer.from("fake video"),
  });
  await expect(page.getByText(`Selected: ${filename}`)).toBeVisible();
  await page.getByTestId("run-analysis").click();
}

function jobByFilename(backend, filename) {
  return [...backend.jobs.values()].find((job) => job.filename === filename);
}

async function historyRowTexts(page) {
  const rows = page.getByTestId("history-card").locator("tbody tr");
  const count = await rows.count();
  const texts = [];
  for (let index = 0; index < count; index += 1) {
    texts.push((await rows.nth(index).innerText()).replace(/\s+/g, " ").trim());
  }
  return texts;
}

function intersects(a, b) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

for (const viewport of VIEWPORTS) {
  test(`layout: the banner never overlaps the upload card at ${viewport.width}px`, async ({ browser }) => {
    const backend = createSharedBackend({ now: NOW });
    backend.createJob({ filename: "other_team_job.mp4", user: E2E_USER });
    const { context, page } = await openAnalyzer(browser, backend, E2E_USER, STATE_A);
    try {
      await page.clock.fastForward(5_100);
      const banner = page.getByTestId("active-jobs-card");
      await expect(banner).toBeVisible();
      await page.setViewportSize(viewport);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(120);

      const overflow = await page.evaluate(() => ({
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        viewport: window.innerWidth,
      }));
      expect(overflow.documentWidth).toBeLessThanOrEqual(overflow.viewport + 1);
      expect(overflow.bodyWidth).toBeLessThanOrEqual(overflow.viewport + 1);

      const bannerBox = await banner.boundingBox();
      const uploadBox = await page.getByTestId("upload-card").boundingBox();
      const findersBox = await page.getByTestId("ai-finders-card").boundingBox();
      expect(intersects(bannerBox, uploadBox), "banner intersects the upload card").toBe(false);
      expect(intersects(bannerBox, findersBox), "banner intersects the AI finders card").toBe(false);
      expect(uploadBox.y - (bannerBox.y + bannerBox.height)).toBeGreaterThanOrEqual(8);

      await banner.screenshot({
        path: `test-results/screens/r8/banner-a-${viewport.width}.png`,
        animations: "disabled",
      });
    } finally {
      await context.close();
    }
  });
}

test("both logins see the same History and the BY column names the right person", async ({ browser }) => {
  const backend = createSharedBackend({ now: NOW });
  backend.seedReport({ filename: "a_report.mp4", user: E2E_USER, createdAt: "2026-11-22T10:00:00Z" });
  backend.seedReport({ filename: "b_report.mp4", user: E2E_USER_B, createdAt: "2026-11-22T11:00:00Z" });

  const a = await openAnalyzer(browser, backend, E2E_USER, STATE_A);
  const b = await openAnalyzer(browser, backend, E2E_USER_B, STATE_B);
  try {
    await expect(a.page.getByTestId("history-by-cell")).toHaveCount(2);
    // RUN 13: B is a second context with its own fetch. Sampling it straight after A's
    // rows are ready lost the race in a full-suite run (B was still empty), so wait for
    // B's History too. The comparison below is unchanged.
    await expect(b.page.getByTestId("history-by-cell")).toHaveCount(2);
    const fromA = await historyRowTexts(a.page);
    const fromB = await historyRowTexts(b.page);
    expect(fromA.length).toBe(2);
    expect(fromB).toEqual(fromA);
    expect(fromA[0]).toContain("b_report.mp4");
    expect(fromA[1]).toContain("a_report.mp4");
    expect(fromA[0]).toContain("b ");
    expect(fromA[1]).toContain("e2e ");
    await expect(b.page.getByTestId("history-by-cell").first()).toHaveAttribute(
      "title",
      E2E_USER_B.email,
    );

    await b.page.getByRole("button", { name: /Sign out/ }).click();
    await b.page.waitForURL(/\/login/, { timeout: 30_000 });
    await a.page.getByRole("button", { name: /Refresh/ }).first().click();
    await expect(a.page.getByTestId("history-card")).toContainText("a_report.mp4");
    await expect(a.page).toHaveURL(/\/analyzer$/);
  } finally {
    await a.context.close();
    await b.context.close();
  }
});

test("B sees A's job running, watches it live, and writes no qc_active_job", async ({ browser }) => {
  const backend = createSharedBackend({ now: NOW });
  const a = await openAnalyzer(browser, backend, E2E_USER, STATE_A);
  const b = await openAnalyzer(browser, backend, E2E_USER_B, STATE_B);
  try {
    await uploadAndRun(a.page, "jade_roller.mp4");
    await expect.poll(() => Boolean(jobByFilename(backend, "jade_roller.mp4"))).toBe(true);
    const job = jobByFilename(backend, "jade_roller.mp4");
    backend.advance(job.jobId, "visual", 45);

    await b.page.clock.fastForward(5_100);
    const row = b.page.getByTestId("active-job-row");
    await expect(row).toHaveCount(1);
    await expect(row.getByTestId("active-job-file")).toHaveText("jade_roller.mp4");
    await expect(row.getByTestId("active-job-started-by")).toHaveText("e2e");
    await expect(row.getByTestId("active-job-started-by")).toHaveAttribute("title", E2E_USER.email);
    await expect(row.getByTestId("active-job-platforms")).toContainText(/All platforms|tiktok/);
    await expect(row.getByTestId("active-job-stage")).toContainText("Vision Analysis");
    await expect(row.getByTestId("active-job-stage")).toContainText("45%");

    // A's own page has its normal panel and no banner row for its own job.
    await expect(a.page.getByText(/Active Analysis in Progress/)).toBeVisible();
    await expect(a.page.getByText("Running now")).toHaveCount(0);

    await b.page.getByTestId("active-jobs-card").screenshot({
      path: "test-results/screens/r8/banner-b.png",
      animations: "disabled",
    });

    await row.getByRole("button", { name: "Watch jade_roller.mp4" }).click();
    await expect(b.page.getByText(/Active Analysis in Progress/)).toBeVisible();
    await expect(b.page.getByTestId("analysis-progress-pct")).toHaveText("45%");
    await expect(b.page.getByTestId("run-analysis")).toBeDisabled();
    expect(await b.page.evaluate(() => localStorage.getItem("qc_active_job"))).toBeNull();
    // The banner only hides the job this browser is watching.
    await expect(b.page.getByTestId("active-jobs-card")).toHaveCount(0);

    backend.advance(job.jobId, "qc_checks", 70);
    await a.page.clock.fastForward(2_100);
    await b.page.clock.fastForward(2_100);
    await expect(a.page.getByTestId("analysis-progress-pct")).toHaveText("70%");
    await expect(b.page.getByTestId("analysis-progress-pct")).toHaveText("70%");

    // Reload mid-job: the row comes back from the server and Watch works again.
    await b.page.reload();
    await expect(b.page.getByTestId("upload-card")).toBeVisible();
    await b.page.clock.fastForward(5_100);
    const reloadedRow = b.page.getByTestId("active-job-row");
    await expect(reloadedRow).toHaveCount(1);
    await reloadedRow.getByRole("button", { name: "Watch jade_roller.mp4" }).click();
    await expect(b.page.getByTestId("analysis-progress-pct")).toHaveText("70%");

    await a.page.getByTestId("upload-card").screenshot({
      path: "test-results/screens/r8/banner-a-own.png",
      animations: "disabled",
    });
  } finally {
    await a.context.close();
    await b.context.close();
  }
});

test("completion reaches A, the watching B and a third teammate's History", async ({ browser }) => {
  const backend = createSharedBackend({ now: NOW });
  backend.seedReport({ filename: "older_report.mp4", user: E2E_USER, createdAt: "2026-11-21T10:00:00Z" });
  const a = await openAnalyzer(browser, backend, E2E_USER, STATE_A);
  const b = await openAnalyzer(browser, backend, E2E_USER_B, STATE_B);
  const c = await openAnalyzer(browser, backend, E2E_USER_B, STATE_B);
  try {
    await uploadAndRun(a.page, "grace_serum.mp4");
    await expect.poll(() => Boolean(jobByFilename(backend, "grace_serum.mp4"))).toBe(true);
    const job = jobByFilename(backend, "grace_serum.mp4");
    backend.advance(job.jobId, "prediction", 90);

    await b.page.clock.fastForward(5_100);
    await b.page.getByRole("button", { name: "Watch grace_serum.mp4" }).click();
    await c.page.clock.fastForward(5_100);
    await expect(c.page.getByTestId("active-job-row")).toHaveCount(1);

    backend.complete(job.jobId);
    await a.page.clock.fastForward(2_100);
    await b.page.clock.fastForward(2_100);
    await c.page.clock.fastForward(5_100);

    await expect(a.page.getByTestId("overall-verdict")).toBeVisible();
    await expect(b.page.getByTestId("overall-verdict")).toBeVisible();
    await expect(c.page.getByTestId("active-jobs-card")).toHaveCount(0);
    await expect(c.page.getByTestId("history-card")).toContainText("grace_serum.mp4");

    const histories = await Promise.all([
      historyRowTexts(a.page),
      historyRowTexts(b.page),
      historyRowTexts(c.page),
    ]);
    expect(histories[1]).toEqual(histories[0]);
    expect(histories[2]).toEqual(histories[0]);
  } finally {
    await a.context.close();
    await b.context.close();
    await c.context.close();
  }
});

test("B stops A's job after a named confirmation, and a just-finished job says so", async ({ browser }) => {
  const backend = createSharedBackend({ now: NOW });
  const a = await openAnalyzer(browser, backend, E2E_USER, STATE_A);
  const b = await openAnalyzer(browser, backend, E2E_USER_B, STATE_B);
  try {
    await uploadAndRun(a.page, "jade_roller.mp4");
    await expect.poll(() => Boolean(jobByFilename(backend, "jade_roller.mp4"))).toBe(true);
    const job = jobByFilename(backend, "jade_roller.mp4");
    backend.advance(job.jobId, "visual", 45);

    await b.page.clock.fastForward(5_100);
    await b.page.getByRole("button", { name: "Stop jade_roller.mp4" }).click();
    const dialog = b.page.getByTestId("stop-job-dialog");
    await expect(dialog).toBeVisible();
    await expect(b.page.getByTestId("stop-job-message")).toContainText("jade_roller.mp4");
    await expect(b.page.getByTestId("stop-job-message")).toContainText("started by e2e");
    await b.page.getByTestId("stop-job-confirm").click();

    await expect(b.page.getByText(/Analysis stopped\. No report was saved/)).toBeVisible();
    await a.page.clock.fastForward(2_100);
    await expect(a.page.getByText(/Analysis stopped\. No report was saved/)).toBeVisible();
    await b.page.clock.fastForward(5_100);
    await expect(b.page.getByTestId("active-jobs-card")).toHaveCount(0);
    const history = await historyRowTexts(b.page);
    expect(history.some((row) => row.includes("jade_roller.mp4"))).toBe(false);

    // Second job: it finishes after B sees the row but before B confirms,
    // so the 409 path explains it instead of pretending a stop happened.
    await uploadAndRun(a.page, "late_finish.mp4");
    await expect.poll(() => Boolean(jobByFilename(backend, "late_finish.mp4"))).toBe(true);
    const late = jobByFilename(backend, "late_finish.mp4");
    backend.advance(late.jobId, "prediction", 90);
    const lateRow = b.page.getByTestId("active-job-row").filter({ hasText: "late_finish.mp4" });
    await expect(lateRow).toHaveCount(1);
    await lateRow.getByRole("button", { name: "Stop late_finish.mp4" }).click();
    const lateDialog = b.page.getByTestId("stop-job-dialog");
    await expect(lateDialog).toBeVisible();
    backend.complete(late.jobId);
    await b.page.getByTestId("stop-job-confirm").click();
    await expect(b.page.getByText(/This analysis is already completed\./)).toBeVisible();
    await b.page.clock.fastForward(5_100);
    await expect(b.page.getByTestId("active-jobs-card")).toHaveCount(0);
  } finally {
    await a.context.close();
    await b.context.close();
  }
});

test("A stops its own job and B's banner clears on the next poll", async ({ browser }) => {
  const backend = createSharedBackend({ now: NOW });
  const a = await openAnalyzer(browser, backend, E2E_USER, STATE_A);
  const b = await openAnalyzer(browser, backend, E2E_USER_B, STATE_B);
  try {
    a.page.on("dialog", (dialog) => dialog.accept());
    await uploadAndRun(a.page, "own_stop.mp4");
    await expect.poll(() => Boolean(jobByFilename(backend, "own_stop.mp4"))).toBe(true);
    backend.advance(jobByFilename(backend, "own_stop.mp4").jobId, "transcription", 30);

    await b.page.clock.fastForward(5_100);
    await expect(b.page.getByTestId("active-job-row")).toHaveCount(1);

    await a.page.getByRole("button", { name: /Stop Analysis/ }).click();
    await expect(a.page.getByText(/Analysis stopped\. No report was saved/)).toBeVisible();
    await b.page.clock.fastForward(5_100);
    await expect(b.page.getByTestId("active-jobs-card")).toHaveCount(0);
  } finally {
    await a.context.close();
    await b.context.close();
  }
});

test("a failed job clears the banner and shows B the error while watching", async ({ browser }) => {
  const backend = createSharedBackend({ now: NOW });
  const a = await openAnalyzer(browser, backend, E2E_USER, STATE_A);
  const b = await openAnalyzer(browser, backend, E2E_USER_B, STATE_B);
  try {
    await uploadAndRun(a.page, "broken_clip.mp4");
    await expect.poll(() => Boolean(jobByFilename(backend, "broken_clip.mp4"))).toBe(true);
    const job = jobByFilename(backend, "broken_clip.mp4");
    backend.advance(job.jobId, "qc_checks", 70);
    await b.page.clock.fastForward(5_100);
    await b.page.getByRole("button", { name: "Watch broken_clip.mp4" }).click();

    backend.fail(job.jobId, "Test pipeline failure");
    await b.page.clock.fastForward(2_100);
    await expect(b.page.getByText("Test pipeline failure")).toBeVisible();
    await b.page.clock.fastForward(5_100);
    await expect(b.page.getByTestId("active-jobs-card")).toHaveCount(0);
  } finally {
    await a.context.close();
    await b.context.close();
  }
});

test("the duplicate guard offers Open it, Run anyway and Cancel, and the server enforces 409", async ({ browser }) => {
  const backend = createSharedBackend({ now: NOW });
  const a = await openAnalyzer(browser, backend, E2E_USER, STATE_A);
  const b = await openAnalyzer(browser, backend, E2E_USER_B, STATE_B);
  try {
    b.page.on("dialog", (dialog) => dialog.accept());
    await uploadAndRun(a.page, "jade_roller.mp4");
    await expect.poll(() => Boolean(jobByFilename(backend, "jade_roller.mp4"))).toBe(true);
    const job = jobByFilename(backend, "jade_roller.mp4");
    backend.advance(job.jobId, "visual", 45);
    await b.page.clock.fastForward(5_100);

    // A different name never shows the dialog and starts its own job.
    await uploadAndRun(b.page, "different_file.mp4");
    await expect(b.page.getByTestId("duplicate-job-dialog")).toHaveCount(0);
    await expect(b.page.getByText(/Active Analysis in Progress/)).toBeVisible();
    await expect.poll(() => Boolean(jobByFilename(backend, "different_file.mp4"))).toBe(true);
    await b.page.getByRole("button", { name: /Stop Analysis/ }).click();
    await expect(b.page.getByText(/Analysis stopped\. No report was saved/)).toBeVisible();

    // Same name: dialog with the job, the starter and the three actions.
    await uploadAndRun(b.page, "jade_roller.mp4");
    const dialog = b.page.getByTestId("duplicate-job-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("jade_roller.mp4 is already being analysed by e2e");
    await b.page.getByTestId("duplicate-cancel").click();
    await expect(dialog).toHaveCount(0);
    expect([...backend.jobs.values()].filter((item) => item.filename === "jade_roller.mp4")).toHaveLength(1);

    // Run anyway: allowDuplicate reaches the server and a second job appears.
    await uploadAndRun(b.page, "jade_roller.mp4");
    await expect(dialog).toBeVisible();
    await b.page.getByTestId("duplicate-run-anyway").click();
    await expect.poll(() => [...backend.jobs.values()].filter((item) => item.filename === "jade_roller.mp4").length).toBe(2);
    await b.page.clock.fastForward(5_100);
    const bannerFiles = await b.page.getByTestId("active-job-file").allInnerTexts();
    expect(bannerFiles.filter((name) => name === "jade_roller.mp4")).toHaveLength(1);

    // B's own second run is watched by B, which disables Run; stop it before
    // the next upload so the button is enabled again.
    await b.page.getByRole("button", { name: /Stop Analysis/ }).click();
    await expect(b.page.getByText(/Analysis stopped\. No report was saved/)).toBeVisible();

    // Server 409 when the client pre-check is bypassed: the upload still shows the dialog.
    await b.page.reload();
    await expect(b.page.getByTestId("upload-card")).toBeVisible();
    await b.page.route(/\/api\/analyze\/active(\?.*)?$/, (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ jobs: [] }),
    }));
    await uploadAndRun(b.page, "jade_roller.mp4");
    await expect(dialog).toBeVisible();

    // Open it: B watches A's job with no qc_active_job and the same progress.
    await b.page.getByTestId("duplicate-open").click();
    await expect(b.page.getByText(/Active Analysis in Progress/)).toBeVisible();
    await b.page.clock.fastForward(2_100);
    await expect(b.page.getByTestId("analysis-progress-pct")).toHaveText("45%");
    expect(await b.page.evaluate(() => localStorage.getItem("qc_active_job"))).toBeNull();
  } finally {
    await a.context.close();
    await b.context.close();
  }
});

test("a stalled job is tagged and can still be stopped; four jobs show three rows and +N more", async ({ browser }) => {
  const backend = createSharedBackend({ now: NOW });
  const stalled = backend.createJob({ filename: "stalled_job.mp4", user: E2E_USER });
  backend.advance(stalled.jobId, "visual", 45);
  backend.setHeartbeat(stalled.jobId, new Date(NOW - 10 * 60 * 1000).toISOString());
  const b = await openAnalyzer(browser, backend, E2E_USER_B, STATE_B);
  try {
    await b.page.clock.fastForward(5_100);
    const firstRow = b.page.getByTestId("active-job-row").first();
    await expect(firstRow.getByTestId("active-job-stalled")).toHaveText("stalled?");

    backend.createJob({ filename: "second_job.mp4", user: E2E_USER });
    backend.createJob({ filename: "third_job.mp4", user: E2E_USER });
    backend.createJob({ filename: "fourth_job.mp4", user: E2E_USER });
    await b.page.clock.fastForward(5_100);
    await expect(b.page.getByTestId("active-job-row")).toHaveCount(3);
    await expect(b.page.getByTestId("active-jobs-more")).toHaveText("+1 more");
    const files = await b.page.getByTestId("active-job-file").allInnerTexts();
    expect(files).toEqual(["stalled_job.mp4", "second_job.mp4", "third_job.mp4"]);

    await firstRow.getByRole("button", { name: "Stop stalled_job.mp4" }).click();
    await b.page.getByTestId("stop-job-confirm").click();
    await expect(b.page.getByText(/Analysis stopped\. No report was saved/)).toBeVisible();
  } finally {
    await b.context.close();
  }
});

test("a hidden tab polls nothing until it is visible again", async ({ browser }) => {
  const backend = createSharedBackend({ now: NOW });
  backend.createJob({ filename: "hidden_tab.mp4", user: E2E_USER });
  const b = await openAnalyzer(browser, backend, E2E_USER_B, STATE_B);
  try {
    await b.page.clock.fastForward(5_100);
    await expect(b.page.getByTestId("active-job-row")).toHaveCount(1);
    const before = backend.activeRequests.filter((entry) => entry.userId === E2E_USER_B.id).length;

    await b.page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await b.page.clock.fastForward(15_100);
    const hiddenCount = backend.activeRequests.filter((entry) => entry.userId === E2E_USER_B.id).length;
    expect(hiddenCount).toBe(before);

    await b.page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect.poll(
      () => backend.activeRequests.filter((entry) => entry.userId === E2E_USER_B.id).length,
    ).toBeGreaterThan(before);
  } finally {
    await b.context.close();
  }
});

test("the banner is announced and keyboard operable", async ({ browser }) => {
  const backend = createSharedBackend({ now: NOW });
  backend.createJob({ filename: "a11y_job.mp4", user: E2E_USER });
  const b = await openAnalyzer(browser, backend, E2E_USER_B, STATE_B);
  try {
    await b.page.clock.fastForward(5_100);
    const banner = b.page.getByTestId("active-jobs-card");
    await expect(banner).toHaveAttribute("role", "status");
    await expect(banner).toHaveAttribute("aria-live", "polite");
    await expect(b.page.getByRole("button", { name: "Watch a11y_job.mp4" })).toBeVisible();
    await expect(b.page.getByRole("button", { name: "Stop a11y_job.mp4" })).toBeVisible();
    await b.page.getByRole("button", { name: "Watch a11y_job.mp4" }).focus();
    await b.page.keyboard.press("Enter");
    await expect(b.page.getByText(/Active Analysis in Progress/)).toBeVisible();
  } finally {
    await b.context.close();
  }
});

test("an anonymous context never receives job data", async ({ browser }) => {
  // No storage state: this context never signed in.
  const context = await browser.newContext({ baseURL: BASE_URL, storageState: { cookies: [], origins: [] } });
  try {
    expect(await context.cookies()).toEqual([]);
    const response = await context.request.get("/api/analyze/active", { maxRedirects: 0 });
    const text = await response.text();
    expect(response.status()).toBe(401);
    expect(await response.json()).toEqual({ error: "Authentication required" });
    expect(text).not.toContain("jobId");
    expect(text).not.toContain("jade_roller");

    const page = await context.newPage();
    await page.goto("/analyzer");
    await page.waitForURL(/\/login/, { timeout: 30_000 });
    await expect(page.locator("#login-email")).toBeVisible();
  } finally {
    await context.close();
  }
});
