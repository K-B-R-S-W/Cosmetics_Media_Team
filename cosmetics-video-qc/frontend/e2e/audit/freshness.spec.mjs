/**
 * RUN 10 — FINAL AUDIT (read-only). Freshness and failure honesty (Part C3 / D3).
 *
 * Two questions the report needs answered with evidence:
 *   1. When a saved report is open and the report API then FAILS, does the stale
 *      report stay on screen as if it were live?
 *   2. When the STATUS endpoint returns a 500 (not a 404), does the page notice?
 *
 * Both are recorded into docs/audits/final-check-assets/freshness.json.
 * Nothing real is contacted.
 */
import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const OUT_DIR = path.resolve("..", "..", "docs", "audits", "final-check-assets");
const OUT_FILE = path.join(OUT_DIR, "freshness.json");
const SHOT_DIR = path.join(OUT_DIR, "screens", "freshness");

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

const JOB_ID = "11111111-1111-4111-8111-111111111111";

const REPORT = {
  success: true,
  jobId: JOB_ID,
  videoId: "video-1",
  filename: "jade_roller.mp4",
  verdict: "NEEDS_FIXES",
  status: "completed",
  predictionStatus: "LOCKED_MUST_FIX",
  mustFixCount: 2,
  recommendedCount: 3,
  strategicCount: 1,
  findings: [
    {
      id: "f1",
      severity: "MUST_FIX",
      category: "audio",
      title: "Loudness above the platform target",
      description: "Integrated loudness measured -9.4 LUFS against a -14 LUFS target.",
      timestampStart: 4.2,
      evidence: { status: "measured" },
    },
  ],
  classification: { contentType: "product", productCategory: "skincare", confidence: 92, reasoning: "", needsManualReview: false },
  prediction: null,
  intelligence: { noveltyScore: 85, presenterCluster: "Cluster_01" },
  audioLoudness: { lufsIntegrated: -9.4, lra: 5.1, truePeakDbtp: 0.2 },
  audioTruePeak: 0.2,
  videoEvents: [],
  ctaVerdict: null,
  runAudit: { startedAt: null, finishedAt: null, git: null, stages: [] },
  quality: null,
  qcAiFindings: "off",
  warnings: [],
  summary: "Analysis successfully processed across all agents.",
};

function save(record) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(OUT_FILE, "utf8"));
  } catch {
    data = { generatedAt: null, checks: [] };
  }
  data.generatedAt = new Date().toISOString();
  data.checks = [...(data.checks || []).filter((row) => row.name !== record.name), record];
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(data, null, 2), "utf8");
}

test.beforeAll(() => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
});

async function baseMocks(page) {
  await page.route("**/e2e-assets/**", (r) => r.fulfill({ status: 200, contentType: "image/png", body: png }));
  await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
  await page.route(/\/api\/health(\?.*)?$/, (r) => r.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (r) => r.fulfill(json({ state: "off" })));
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (r) => r.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (r) => r.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/prediction(\?.*)?$/, (r) => r.fulfill(json({ success: true, checkpoints: [] })));
}

async function openWithReport(page) {
  await page.addInitScript((id) => {
    window.localStorage.setItem("qc_active_job", JSON.stringify({ jobId: id, platforms: ["tiktok"] }));
  }, JOB_ID);
  await page.route(new RegExp(`/api/analyze/${JOB_ID}/status(\\?.*)?$`), (r) => r.fulfill(json({
    status: "completed", currentStage: "completed", progressPct: 100,
    createdAt: "2026-11-04T09:30:00Z", onDemandWorker: false, targetPlatforms: ["tiktok"],
  })));
  await page.goto("/analyzer", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2000);
}

test("a saved report that then fails to reload stays on screen as if live", async ({ page }) => {
  await baseMocks(page);

  // 1) The report route answers once with real data.
  let reportCalls = 0;
  await page.route(new RegExp(`/api/analyze/${JOB_ID}/report(\\?.*)?$`), (r) => {
    reportCalls += 1;
    return r.fulfill(json(REPORT));
  });
  await openWithReport(page);

  const before = await page.evaluate(() => (document.body.innerText || "").replace(/\s+/g, " "));
  const hadVerdictBefore = /Overall Verdict: Needs fixes/.test(before);

  // 2) The same route now fails with the generic 500 body.
  await page.unroute(new RegExp(`/api/analyze/${JOB_ID}/report(\\?.*)?$`));
  await page.route(new RegExp(`/api/analyze/${JOB_ID}/report(\\?.*)?$`), (r) => {
    reportCalls += 1;
    return r.fulfill(json({ error: "Internal server error", requestId: "audit" }, 500));
  });

  // Trigger a reload via the History refresh control, then read the screen.
  const refresh = page.getByRole("button", { name: /^Refresh$/ }).first();
  if (await refresh.count()) {
    await refresh.click({ trial: false }).catch(() => {});
  }
  await page.waitForTimeout(2500);

  const after = await page.evaluate(() => (document.body.innerText || "").replace(/\s+/g, " "));
  const showsStaleReport = /Overall Verdict: Needs fixes/.test(after);
  const showsError = /Internal server error|Unable to/.test(after);

  await page.screenshot({ path: path.join(SHOT_DIR, "analyzer-report-after-failed-reload.png"), fullPage: false, animations: "disabled" });

  save({
    name: "analyzer-report-after-failed-reload",
    hadVerdictBefore,
    reportCalls,
    showsStaleReportAfterFailure: showsStaleReport,
    showsErrorAfterFailure: showsError,
    note: "showsStaleReportAfterFailure=true with showsErrorAfterFailure=false means a failed reload leaves the previous report on screen with no staleness hint.",
  });

  expect(hadVerdictBefore).toBe(true);
});

test("the status endpoint returning 500 is not reported to the operator", async ({ page }) => {
  await baseMocks(page);

  // The report works; the STATUS route fails with the generic 500 body.
  await page.route(new RegExp(`/api/analyze/${JOB_ID}/report(\\?.*)?$`), (r) => r.fulfill(json(REPORT)));
  await page.route(new RegExp(`/api/analyze/${JOB_ID}/status(\\?.*)?$`), (r) => r.fulfill(json({ error: "Internal server error", requestId: "audit" }, 500)));

  const consoleErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text().slice(0, 200));
  });

  await page.addInitScript((id) => {
    window.localStorage.setItem("qc_active_job", JSON.stringify({ jobId: id, platforms: ["tiktok"] }));
  }, JOB_ID);
  await page.goto("/analyzer", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);

  const text = await page.evaluate(() => (document.body.innerText || "").replace(/\s+/g, " "));
  await page.screenshot({ path: path.join(SHOT_DIR, "analyzer-status-500.png"), fullPage: false, animations: "disabled" });

  save({
    name: "analyzer-status-500",
    showsAnyError: /error|unavailable|failed|try again/i.test(text),
    showsReport: /Overall Verdict/.test(text),
    consoleErrors,
    excerpt: text.slice(0, 600),
  });

  expect(consoleErrors.length).toBeGreaterThanOrEqual(1);
});
