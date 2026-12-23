/**
 * Analyzer: upload a fixed version (V2, V3...) and compare it with the earlier one.
 * Fake/mock harness only; no live data, no paid analysis.
 */
import crypto from "node:crypto";
import { test, expect } from "@playwright/test";

const J1 = "11111111-1111-4111-8111-111111111111";
const J2 = "22222222-2222-4222-8222-222222222222";
const JPASS = "33333333-3333-4333-8333-333333333333";
const JNEW = "44444444-4444-4444-8444-444444444444";
const NAME = "Garnier Vitamin C serum review with a long file name for the table.mp4";
const IMAGE = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";
const SAME = Buffer.from("exactly the same video bytes");
const json = (body, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

const issue = (title, description, extra = {}) => ({
  id: "x", title, severity: "MUST_FIX", category: "text", timestamp: "00:30", timestampStart: 30, description, recommendation: "", ...extra,
});
const VERSIONS = [
  { version: 1, jobId: J1, verdict: "NEEDS_FIXES", createdAt: "2026-12-17T07:10:00Z" },
  { version: 2, jobId: J2, verdict: "NEEDS_FIXES", createdAt: "2026-12-18T07:10:00Z" },
];
const RECHECK = {
  status: "compared", reason: "", baseVersion: 1, version: 2,
  counts: { still_there: 1, new: 1, please_check: 1, fixed: 1 },
  items: [
    { id: "a", result: "still_there", note: "", beforeJobId: J1, before: issue("Contact not approved", 'The website "wrong-site.lk" is not approved.', { image: IMAGE }), after: issue("Contact not approved", 'The website "wrong-site.lk" is not approved.', { image: IMAGE, timestamp: "00:31" }) },
    { id: "b", result: "new", note: "", beforeJobId: null, before: null, after: issue("Silence", "There is 2.4 s of silence.", { severity: "RECOMMENDED", category: "audio" }) },
    { id: "c", result: "please_check", note: "Not found this time, but the caption could not be read clearly.", beforeJobId: J1, before: issue("Possible Sinhala spelling issue", 'Text "සමට" may be misspelled.', { severity: "RECOMMENDED" }), after: null },
    { id: "d", result: "fixed", note: "The black frames are gone.", beforeJobId: J1, before: issue("Black frames", "Black frames run from 5.0 s to 6.4 s.", { category: "visual" }), after: null },
  ],
};
const report = (jobId, extra = {}) => ({
  success: true, jobId, videoId: "v", filename: NAME, verdict: "NEEDS_FIXES", status: "completed",
  predictionStatus: "LOCKED_MUST_FIX", mustFixCount: 1, recommendedCount: 1, strategicCount: 0,
  findings: [issue("Contact not approved", "Wrong website.")],
  classification: { contentType: "product", productCategory: "skincare", confidence: 90, reasoning: "", needsManualReview: false },
  prediction: null, intelligence: {}, audioLoudness: -14, audioTruePeak: -1, videoEvents: [], ctaVerdict: null,
  runAudit: null, quality: null, qcAiFindings: "off", warnings: [], summary: "", versions: [VERSIONS[0]], recheck: null, ...extra,
});
const INFO = {
  filename: NAME, latestJobId: J1, baseVersion: 1, nextVersion: 2, canRecheck: true, mustFixCount: 2, recommendedCount: 1,
  optionalChecks: ["duration_limit"], durationSec: 30, width: 1080, height: 1920, running: null,
  files: [{ version: 1, size: SAME.length, sha256: crypto.createHash("sha256").update(SAME).digest("hex") }],
};
const historyRow = (jobId, filename, extra = {}) => ({
  id: `h-${jobId}`, job_id: jobId, video_id: "v", verdict: "NEEDS_FIXES", status: "completed", must_fix_count: 1,
  pdf_key: "k", created_at: "2026-12-17T07:10:00Z", videos: { filename },
  analysis_jobs: { created_by_email: "media.editor@cosmetics.lk", status: "completed" }, ...extra,
});

async function mount(page, { info = INFO, infoStatus = 200 } = {}) {
  const state = { posts: [], info, infoStatus, queued: false };
  state.problems = [];
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) state.problems.push(m.text()); });
  page.on("pageerror", (e) => state.problems.push(e.message));
  await page.route(/\/api\/health(\/detail)?(\?.*)?$/, (r) => r.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (r) => r.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (r) => r.fulfill(json({ state: "off" })));
  await page.route(/\/api\/prediction\/checkpoints(\?.*)?$/, (r) => r.fulfill(json({ success: true, checkpoints: [] })));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (r) => r.fulfill(json({ jobs: [
    historyRow(J2, "renamed upload.mp4", { version: 2, original_filename: NAME }),
    historyRow(J1, "clip.mp4", { verdict: "STRATEGIC_REVIEW", must_fix_count: 0 }),
    historyRow(JPASS, "passed.mp4", { verdict: "READY", must_fix_count: 0 }),
  ] })));
  await page.route(new RegExp(`/api/analyze/${J1}/report$`), (r) => r.fulfill(json(report(J1, state.v1 || {}))));
  await page.route(new RegExp(`/api/analyze/${J2}/report$`), (r) => r.fulfill(json(report(J2, { versions: VERSIONS, recheck: RECHECK, ...(state.v2 || {}) }))));
  await page.route(/\/api\/analyze\/[^/]+\/recheck$/, (r) => r.fulfill(json(state.infoStatus === 200 ? state.info : { error: "Internal server error" }, state.infoStatus)));
  await page.route(/\/api\/analyze\/upload-url$/, (r) => r.fulfill(json({ uploadUrl: "http://127.0.0.1:3100/fake-upload", contentType: "video/mp4", jobId: JNEW, videoId: JNEW, filename: "fixed.mp4", path: "uploads/x/fixed.mp4", maxUploadMb: 300 })));
  await page.route(/\/fake-upload$/, (r) => r.fulfill({ status: 200, body: "" }));
  await page.route(/\/api\/analyze$/, (r) => { state.posts.push(r.request().postDataJSON()); return r.fulfill(json(state.postReply || { jobId: JNEW, videoId: JNEW }, state.postReply ? 409 : 200)); });
  await page.route(new RegExp(`/api/analyze/${JNEW}/status(\\?.*)?$`), (r) => r.fulfill(json({ status: "running", currentStage: "ocr", progressPct: 40, createdAt: new Date().toISOString() })));
  return state;
}
const noOverflow = async (page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
const clean = (state) => expect(state.problems.filter((line) => !/favicon|health|net::ERR/i.test(line)), state.problems.join("\n")).toEqual([]);
const file = (buffer, name = "fixed.mp4") => ({ name, mimeType: "video/mp4", buffer });

for (const width of [1440, 820, 390]) {
  test(`history, comparison and popup at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await mount(page);
    await page.goto("/analyzer");
    const rows = page.getByTestId("history-table").locator("tbody tr");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0).getByTestId("history-version-badge")).toHaveText("V2");
    await expect(rows.nth(0).getByTestId("history-file-cell")).toContainText("Garnier Vitamin C");
    await expect(rows.nth(0).getByTestId("history-recheck-button")).toHaveText("Upload V3");
    await expect(rows.nth(1).getByTestId("history-recheck-button")).toHaveText("Upload V2");
    await expect(rows.nth(1).getByTestId("history-version-badge")).toHaveCount(0);
    await expect(rows.nth(2).getByTestId("history-recheck-button")).toHaveCount(0);
    const clipped = await page.getByTestId("history-table").evaluate((table) => [...table.querySelectorAll("td")]
      .filter((cell) => !cell.querySelector(".history-truncate, .history-file-line") && cell.scrollWidth > cell.clientWidth + 1).map((cell) => cell.textContent));
    expect(clipped, "a history cell is cut off").toEqual([]);
    await page.getByTestId("history-card").screenshot({ path: `test-results/screens/recheck/history-${width}.png` });
    await noOverflow(page);

    await rows.nth(0).getByTestId("history-file-cell").click();
    const section = page.getByTestId("recheck-comparison");
    await expect(section).toContainText("Changes since version 1");
    await expect(section.getByTestId("recheck-item")).toHaveCount(4);
    await expect(section.getByTestId("recheck-count-fixed")).toHaveText("Fixed: 1");
    await expect(page.getByTestId("verdict-recheck-button")).toBeVisible();
    const [left, right] = await section.getByTestId("recheck-side").evaluateAll((nodes) => nodes.slice(0, 2).map((n) => n.getBoundingClientRect().toJSON()));
    if (width > 680) expect(Math.abs(left.y - right.y)).toBeLessThan(2);
    else expect(right.y).toBeGreaterThan(left.y + left.height - 1);
    await page.waitForTimeout(600); // the smooth scroll to the top ends
    await section.screenshot({ path: `test-results/screens/recheck/comparison-${width}.png` });
    await page.getByTestId("verdict-card").screenshot({ path: `test-results/screens/recheck/verdict-${width}.png` });
    await noOverflow(page);

    await page.getByTestId("verdict-recheck-button").click();
    await expect(page.getByTestId("recheck-summary")).toContainText("2 must-fix issues and 1 thing to check");
    await expect(page.getByTestId("recheck-checks")).toContainText("Platform duration limit");
    await expect(page.getByTestId("recheck-submit")).toBeDisabled();
    await page.screenshot({ path: `test-results/screens/recheck/popup-${width}.png` });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("recheck-dialog")).toHaveCount(0);
    clean(state);
  });
}

test("a fixed file is uploaded and linked; the row click is not triggered", async ({ page }) => {
  const state = await mount(page);
  await page.goto("/analyzer");
  await page.getByTestId("history-recheck-button").nth(1).click();
  await expect(page.getByTestId("recheck-summary")).toBeVisible();
  await expect(page.getByTestId("verdict-card")).toHaveCount(0);
  await page.getByTestId("recheck-file-input").setInputFiles(file(Buffer.from("a fixed video")));
  await expect(page.getByTestId("recheck-submit")).toBeEnabled();
  await page.screenshot({ path: "test-results/screens/recheck/popup-ready.png" });
  await page.getByTestId("recheck-submit").click();
  await expect.poll(() => state.posts.length).toBe(1);
  expect(state.posts[0]).toMatchObject({ jobId: JNEW, recheckOfJobId: J1, fileSha256: null, optionalChecks: ["duration_limit"], fileSize: 13 });
  await expect(page.getByTestId("recheck-dialog")).toHaveCount(0);
  await expect(page.getByTestId("analysis-progress-pct")).toBeVisible();
  clean(state);
});

test("the same file and a wrong file type are stopped before any upload", async ({ page }) => {
  const state = await mount(page);
  await page.goto("/analyzer");
  await page.getByTestId("history-recheck-button").nth(1).click();
  await expect(page.getByTestId("recheck-summary")).toBeVisible();
  await page.getByTestId("recheck-file-input").setInputFiles(file(SAME));
  await expect(page.getByTestId("recheck-file-error")).toContainText("exactly the same file as version 1");
  await expect(page.getByTestId("recheck-submit")).toBeDisabled();
  await page.screenshot({ path: "test-results/screens/recheck/popup-same-file.png" });
  await page.getByTestId("recheck-file-input").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
  await expect(page.getByTestId("recheck-file-error")).toContainText("Only MP4 and MOV");
  expect(state.posts).toEqual([]);
  clean(state);
});

test("a video that looks different asks to continue anyway", async ({ page }) => {
  const state = await mount(page);
  await page.addInitScript(() => {
    // Test files are not real videos: report a length and shape like a browser would.
    Object.defineProperty(HTMLMediaElement.prototype, "src", { configurable: true, set() { setTimeout(() => this.onloadedmetadata?.(), 0); }, get() { return ""; } });
    Object.defineProperty(HTMLMediaElement.prototype, "duration", { get: () => 95 });
    Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", { get: () => 1920 });
    Object.defineProperty(HTMLVideoElement.prototype, "videoHeight", { get: () => 1080 });
  });
  await page.goto("/analyzer");
  await page.getByTestId("history-recheck-button").nth(1).click();
  await expect(page.getByTestId("recheck-summary")).toBeVisible();
  await page.getByTestId("recheck-file-input").setInputFiles(file(Buffer.from("another video")));
  await expect(page.getByTestId("recheck-different")).toContainText("95 s long and version 1 is 30 s");
  await expect(page.getByTestId("recheck-submit")).toHaveText("Continue anyway");
  await page.screenshot({ path: "test-results/screens/recheck/popup-different.png" });
  await page.getByTestId("recheck-submit").click();
  await expect.poll(() => state.posts.length).toBe(1);
});

test("load error with retry, already running, nothing to fix, and a server refusal", async ({ page }) => {
  const state = await mount(page, { infoStatus: 500 });
  await page.goto("/analyzer");
  const open = () => page.getByTestId("history-recheck-button").nth(1).click();
  await open();
  await expect(page.getByTestId("recheck-load-error")).toContainText("Internal server error");
  state.infoStatus = 200;
  await page.getByTestId("recheck-retry").click();
  await expect(page.getByTestId("recheck-summary")).toBeVisible();
  await page.getByTestId("recheck-cancel").click();
  state.info = { ...INFO, running: { jobId: JNEW, startedBy: "nimal@cosmetics.lk" } };
  await open();
  await expect(page.getByTestId("recheck-running")).toContainText("nimal");
  await page.screenshot({ path: "test-results/screens/recheck/popup-running.png" });
  await page.getByTestId("recheck-close").click();
  state.info = { ...INFO, canRecheck: false };
  await open();
  await expect(page.getByTestId("recheck-not-needed")).toBeVisible();
  await page.getByTestId("recheck-close").click();
  state.info = INFO;
  state.postReply = { error: "recheck_running", startedBy: "nimal@cosmetics.lk" };
  await open();
  await page.getByTestId("recheck-file-input").setInputFiles(file(Buffer.from("a fixed video")));
  await page.getByTestId("recheck-submit").click();
  await expect(page.getByRole("alert").filter({ hasText: "already being checked by nimal" })).toBeVisible();
});

test("version tabs, an older version, a failed comparison and nothing to compare", async ({ page }) => {
  const state = await mount(page);
  state.v1 = { versions: VERSIONS };
  await page.goto(`/analyzer?report=${J2}`);
  await expect(page.getByTestId("version-tab")).toHaveCount(2);
  await page.getByTestId("version-tab").first().click();
  const section = page.getByTestId("recheck-comparison");
  await expect(section).toContainText("Versions of this video");
  await expect(page.getByTestId("verdict-recheck-button")).toHaveCount(0); // only the newest version
  state.v2 = { recheck: { ...RECHECK, status: "unavailable", reason: "the earlier report could not be read", items: [] } };
  await page.getByTestId("version-tab").nth(1).click();
  await expect(page.getByTestId("recheck-unavailable")).toContainText("the earlier report could not be read. The report below is complete.");
  await section.screenshot({ path: "test-results/screens/recheck/comparison-unavailable.png" });
  await page.getByTestId("version-tab").first().click();
  await expect(section).toContainText("Versions of this video");
  state.v2 = { recheck: { ...RECHECK, counts: { still_there: 0, new: 0, please_check: 0, fixed: 0 }, items: [] } };
  await page.getByTestId("version-tab").nth(1).click();
  await expect(page.getByTestId("recheck-empty")).toBeVisible();
  clean(state);
});
