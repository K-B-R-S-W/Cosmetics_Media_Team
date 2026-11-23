/**
 * RUN 10 — FINAL AUDIT (read-only). Dataset diff / static-content hunt (Part C2).
 *
 * Renders each data-driven surface with TWO fixture sets whose every name, number,
 * date, title, platform, email and count differ, then diffs the visible text.
 *
 * Any visible string that still contains a digit, an email, a brand/person name or a
 * date AND is byte-identical in both renders is a candidate for hardcoded content.
 * The spec writes the candidates to docs/audits/final-check-assets/static-content.json
 * and does NOT fail on them: the report classifies each one as a legitimate label or
 * as static data pretending to be live.
 *
 * It also renders each surface with EMPTY data and with FAILING APIs and records
 * anything that still shows a number or a name.
 *
 * Nothing real is contacted; every /api/** call is mocked in this file.
 */
import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const OUT_DIR = path.resolve("..", "..", "docs", "audits", "final-check-assets");
const OUT_FILE = path.join(OUT_DIR, "static-content.json");
const SHOT_DIR = path.join(OUT_DIR, "screens", "static-content");

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

// ---------------------------------------------------------------------------
// Fixture set 1 (jade_roller) and fixture set 2 (everything different).
// ---------------------------------------------------------------------------

function reportFixture(seed) {
  const a = seed === 1;
  return {
    success: true,
    jobId: a ? "11111111-1111-4111-8111-111111111111" : "99999999-9999-4999-8999-999999999999",
    videoId: a ? "video-1" : "video-2",
    filename: a ? "jade_roller.mp4" : "spa-ceylon-reel-seven.mp4",
    verdict: a ? "NEEDS_FIXES" : "STRATEGIC_REVIEW",
    status: a ? "completed" : "degraded",
    predictionStatus: a ? "UNLOCKED" : "LOCKED_MUST_FIX",
    mustFixCount: a ? 2 : 0,
    recommendedCount: a ? 3 : 7,
    strategicCount: a ? 1 : 4,
    findings: a
      ? [
        {
          id: "f1",
          severity: "MUST_FIX",
          category: "audio",
          title: "Loudness above the platform target",
          description: "Integrated loudness measured -9.4 LUFS against a -14 LUFS target.",
          timestampStart: 4.2,
          evidence: { status: "measured" },
        },
        {
          id: "f2",
          severity: "RECOMMENDED",
          category: "visual",
          title: "Hook lands after the first second",
          description: "The product appears at 1.6 s.",
          timestampStart: 1.6,
          evidence: { status: "measured" },
        },
      ]
      : [
        {
          id: "f9",
          severity: "RECOMMENDED",
          category: "text",
          title: "Contact number does not match the allowed list",
          description: "The on-screen number is 0771234567.",
          timestampStart: 12.9,
          evidence: { status: "measured" },
        },
      ],
    classification: {
      contentType: a ? "product" : "tutorial",
      productCategory: a ? "skincare" : "haircare",
      confidence: a ? 92 : 41,
      reasoning: "",
      needsManualReview: !a,
    },
    prediction: {
      id: a ? "pred-1" : "pred-2",
      platform: a ? "tiktok" : "instagram",
      contentType: a ? "product" : "tutorial",
      productCategory: a ? "skincare" : "haircare",
      p25: a ? 1200 : 87,
      p50: a ? 4500 : 640,
      p75: a ? 12000 : 3300,
      confidence: a ? 85 : 22,
      calibrationFactor: a ? 1 : 1.42,
      benchmarkOwn: 0,
      benchmarkCompetitor: 0,
      presenterClusterId: null,
      presenterSpreadMultiplier: 1,
      isNewPresenter: false,
      isLegacyFallback: false,
      noveltyScore: a ? 85 : 12,
      noveltyRisk: a ? "LOW" : "HIGH",
      timingScore: 1,
      timingNote: "",
      narrative: a
        ? "**Strong opening:** the product lands in the first two seconds."
        : "**Weak opening:** the product is not visible until 14 seconds.",
      positiveSignals: [],
      negativeSignals: [],
      publishedPostUrl: null,
      publishedPlatformPostId: null,
      postLinkedAt: null,
      actualCheckpoints: [],
    },
    intelligence: { noveltyScore: a ? 85 : 12, presenterCluster: a ? "Cluster_01" : "Cluster_42" },
    audioLoudness: a ? { lufsIntegrated: -9.4, lra: 5.1, truePeakDbtp: 0.2 } : { lufsIntegrated: -21.7, lra: 11.4, truePeakDbtp: -3.9 },
    audioTruePeak: a ? 0.2 : -3.9,
    videoEvents: [],
    ctaVerdict: null,
    runAudit: { startedAt: null, finishedAt: null, git: null, stages: [] },
    quality: null,
    qcAiFindings: "off",
    warnings: [],
    summary: a ? "Analysis successfully processed across all agents." : "Three stages were degraded for this run.",
  };
}

function historyFixture(seed) {
  const a = seed === 1;
  return {
    jobs: [
      {
        id: a ? "report-1" : "report-9",
        job_id: a ? "11111111-1111-4111-8111-111111111111" : "99999999-9999-4999-8999-999999999999",
        video_id: a ? "video-1" : "video-2",
        platform: "all",
        verdict: a ? "NEEDS_FIXES" : "READY",
        status: a ? "completed" : "completed",
        must_fix_count: a ? 2 : 0,
        pdf_key: null,
        created_at: a ? "2026-11-04T09:30:00Z" : "2026-10-17T04:05:00Z",
        videos: { filename: a ? "jade_roller.mp4" : "spa-ceylon-reel-seven.mp4" },
        analysis_jobs: {
          target_platforms: a ? ["tiktok"] : ["instagram", "facebook"],
          status: "completed",
          created_at: a ? "2026-11-04T09:30:00Z" : "2026-10-17T04:05:00Z",
          created_by_email: a ? "media@media.cosmetics.lk" : "editor@example.org",
        },
      },
    ],
  };
}

function dashboardFixture(seed) {
  const a = seed === 1;
  return {
    stats: {
      videosAnalyzed: a ? 23 : 7,
      mustFixRate: a ? "31.4%" : "0.0%",
      passRate: a ? "68.6%" : "100.0%",
      avgProcessingTime: a ? "3m 12s" : "9m 48s",
      totalCost: a ? 4.87 : 0.11,
    },
    recent: [
      {
        jobId: a ? "11111111-1111-4111-8111-111111111111" : "99999999-9999-4999-8999-999999999999",
        filename: a ? "jade_roller.mp4" : "spa-ceylon-reel-seven.mp4",
        verdict: a ? "NEEDS_FIXES" : "READY",
        status: "completed",
        mustFixCount: a ? 2 : 0,
        createdAt: a ? "2026-11-20T09:12:00Z" : "2026-10-17T04:05:00Z",
      },
    ],
    queue: { queued: 0, running: 0 },
  };
}

function competitorsFixture(seed) {
  const a = seed === 1;
  return {
    status: a ? "STANDBY" : "RUNNING",
    postsIngested: a ? 290 : 41,
    platformCounts: a ? { instagram: 102, tiktok: 98, facebook: 90, youtube: 0 } : { instagram: 41, tiktok: 0, facebook: 0, youtube: 0 },
    platformRows: a ? { instagram: 17, tiktok: 17, facebook: 16, youtube: 10 } : { instagram: 3, tiktok: 0, facebook: 0, youtube: 0 },
    youtube: { rows: a ? 10 : 0, token: false, dataApiKey: false },
    schedule: { weekday: "sunday", hour: 3, text: "" },
    scan: { runId: null, status: null, results: [] },
    total: 1,
    offset: 0,
    limit: 50,
    sort: "newest",
    ownBrands: [],
    lastSync: a ? "2026-11-20T09:00:00Z" : "2026-10-01T02:00:00Z",
    posts: [
      {
        id: a ? "post-1" : "post-9",
        competitor: a ? "Spa Ceylon" : "Watsan.lk",
        platform: a ? "instagram" : "instagram",
        url: a ? "https://instagram.com/p/1" : "https://instagram.com/p/9",
        date: a ? "2026-11-18" : "2026-10-09",
        contentType: "product",
        productCategory: a ? "skincare" : "haircare",
        mediaType: "reel",
        views: a ? 26230 : 118,
        likes: a ? 251 : 3,
        caption: a ? "A real caption with #skincare" : "A different caption with #haircare",
        isOwn: false,
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

async function installMocks(page, { seed = 1, mode = "data" } = {}) {
  await page.route("**/e2e-assets/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: png }));

  if (mode === "fail") {
    // EVERY api call fails with a 500 whose body is the shape internalError returns.
    await page.route(/\/api\/.*/, (route) => route.fulfill(json({ error: "Internal server error", requestId: "audit" }, 500)));
    return;
  }
  if (mode === "empty") {
    await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
    await page.route(/\/api\/health(\?.*)?$/, (r) => r.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
    await page.route(/\/api\/dashboard(\?.*)?$/, (r) => r.fulfill(json({ stats: {}, recent: [], queue: {} })));
    await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (r) => r.fulfill(json({ points: [] })));
    await page.route(/\/api\/analyze\/active(\?.*)?$/, (r) => r.fulfill(json({ jobs: [] })));
    await page.route(/\/api\/analyze\/history(\?.*)?$/, (r) => r.fulfill(json({ jobs: [] })));
    await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (r) => r.fulfill(json({ state: "off" })));
    await page.route(/\/api\/settings\/keys(\?.*)?$/, (r) => r.fulfill(json({ keys: {} })));
    await page.route(/\/api\/settings\/costs(\?.*)?$/, (r) => r.fulfill(json({ today: 0, month: 0, budget: 5, videos: [] })));
    await page.route(/\/api\/settings\/competitors(\?.*)?$/, (r) => r.fulfill(json({ competitors: [], ownBrands: [] })));
    await page.route(/\/api\/settings(\?.*)?$/, (r) => r.fulfill(json({ brand: {}, platforms: {}, cost: {}, modelRouting: {} })));
    await page.route(/\/api\/competitors\/check(\?.*)?$/, (r) => r.fulfill(json({ runs: [], latest: null })));
    await page.route(/\/api\/competitors\/reports(\?.*)?$/, (r) => r.fulfill(json({ reports: [] })));
    await page.route(/\/api\/competitors\/ads(\?.*)?$/, (r) => r.fulfill(json({ ads: [], counts: {}, totalAds: 0, platforms: [] })));
    await page.route(/\/api\/competitors\/kpi(\?.*)?$/, (r) => r.fulfill(json({ months: [], rows: [] })));
    await page.route(/\/api\/competitors(\?.*)?$/, (r) => r.fulfill(json({
      status: "STANDBY", posts: [], total: 0, platformCounts: {}, platformRows: {},
      youtube: { rows: 0, token: false, dataApiKey: false },
      schedule: { weekday: "sunday", hour: 3, text: "" }, scan: { results: [] }, ownBrands: [], lastSync: null,
    })));
    await page.route(/\/api\/prediction(\?.*)?$/, (r) => r.fulfill(json({ success: true, checkpoints: [] })));
    await page.route(/\/api\/what-if(\?.*)?$/, (r) => r.fulfill(json({ success: true, talentOptions: [], timingWindows: [] })));
    return;
  }

  await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
  await page.route(/\/api\/health(\?.*)?$/, (r) => r.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
  await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (r) => r.fulfill(json({ points: [] })));
  await page.route(/\/api\/dashboard(\?.*)?$/, (r) => r.fulfill(json(dashboardFixture(seed))));
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (r) => r.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (r) => r.fulfill(json(historyFixture(seed))));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (r) => r.fulfill(json({ state: "off" })));
  await page.route(/\/api\/settings\/keys(\?.*)?$/, (r) => r.fulfill(json({ keys: {} })));
  await page.route(/\/api\/settings\/costs(\?.*)?$/, (r) => r.fulfill(json({ today: 0, month: 0, budget: 5, videos: [] })));
  await page.route(/\/api\/settings\/competitors(\?.*)?$/, (r) => r.fulfill(json({ competitors: [], ownBrands: [] })));
  await page.route(/\/api\/settings(\?.*)?$/, (r) => r.fulfill(json({ brand: {}, platforms: {}, cost: {}, modelRouting: {} })));
  await page.route(/\/api\/competitors\/check(\?.*)?$/, (r) => r.fulfill(json({ runs: [], latest: null })));
  await page.route(/\/api\/competitors\/reports(\?.*)?$/, (r) => r.fulfill(json({ reports: [] })));
  await page.route(/\/api\/competitors\/ads(\?.*)?$/, (r) => r.fulfill(json({ ads: [], counts: {}, totalAds: 0, platforms: [] })));
  await page.route(/\/api\/competitors\/kpi(\?.*)?$/, (r) => r.fulfill(json({ months: [], rows: [] })));
  await page.route(/\/api\/competitors(\?.*)?$/, (r) => r.fulfill(json(competitorsFixture(seed))));
  await page.route(/\/api\/prediction(\?.*)?$/, (r) => r.fulfill(json({ success: true, checkpoints: [] })));
  await page.route(/\/api\/what-if(\?.*)?$/, (r) => r.fulfill(json({ success: true, talentOptions: [], timingWindows: [] })));
}

/** Analyzer with a saved report open (the report view is the data-heavy surface). */
async function openAnalyzerReport(page, seed) {
  const jobId = seed === 1 ? "11111111-1111-4111-8111-111111111111" : "99999999-9999-4999-8999-999999999999";
  await page.addInitScript((id) => {
    window.localStorage.setItem("qc_active_job", JSON.stringify({ jobId: id, platforms: ["tiktok"] }));
  }, jobId);
  await page.route(new RegExp(`/api/analyze/${jobId}/status(\\?.*)?$`), (r) => r.fulfill(json({
    status: seed === 1 ? "completed" : "degraded",
    currentStage: "completed",
    progressPct: 100,
    createdAt: "2026-11-04T09:30:00Z",
    onDemandWorker: false,
    targetPlatforms: seed === 1 ? ["tiktok"] : ["instagram"],
  })));
  await page.route(new RegExp(`/api/analyze/${jobId}/report(\\?.*)?$`), (r) => r.fulfill(json(reportFixture(seed))));
  await page.goto("/analyzer");
  await page.waitForLoadState("domcontentloaded");
  await page.waitForTimeout(1500);
}

async function visibleText(page) {
  return page.evaluate(() => (document.body.innerText || "").replace(/\s+/g, " ").trim());
}

/** Tokens that look like data: contain a digit, or an @, or a month prefix. */
function dataTokens(text) {
  return [...new Set(
    text
      .split(/[\s,;:·•|/()[\]{}"“”]+/)
      .map((token) => token.replace(/[.]+$/, "").trim())
      .filter((token) => token.length >= 2),
  )].filter((token) => /\d/.test(token) || token.includes("@") || /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(token));
}

function loadResults() {
  try {
    return JSON.parse(fs.readFileSync(OUT_FILE, "utf8"));
  } catch {
    return { generatedAt: null, surfaces: [] };
  }
}

function saveResults(data) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(data, null, 2), "utf8");
}

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
});

const SURFACES = [
  { name: "analyzer-report", open: openAnalyzerReport },
  { name: "dashboard", open: async (page) => { await page.goto("/"); await page.waitForTimeout(1200); } },
  { name: "competitors", open: async (page) => { await page.goto("/competitors"); await page.waitForTimeout(1500); } },
  { name: "settings", open: async (page) => { await page.goto("/settings"); await page.waitForTimeout(1500); } },
];

for (const surface of SURFACES) {
  test(`${surface.name}: fixture set 1 vs set 2 vs empty vs failing`, async ({ page }) => {
    const record = { surface: surface.name, candidates: [], emptyStillShows: [], failingStillShows: [] };

    // --- set 1 ---
    await installMocks(page, { seed: 1, mode: "data" });
    await surface.open(page, 1);
    const text1 = await visibleText(page);
    await page.screenshot({ path: path.join(SHOT_DIR, `${surface.name}-set1.png`), fullPage: false, animations: "disabled" });

    // --- set 2 (everything different) ---
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await installMocks(page, { seed: 2, mode: "data" });
    await surface.open(page, 2);
    const text2 = await visibleText(page);
    await page.screenshot({ path: path.join(SHOT_DIR, `${surface.name}-set2.png`), fullPage: false, animations: "disabled" });

    // Identical data-bearing tokens across two completely different datasets.
    const tokens1 = new Set(dataTokens(text1));
    const tokens2 = new Set(dataTokens(text2));
    record.candidates = [...tokens1].filter((token) => tokens2.has(token)).sort();

    // --- empty ---
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await installMocks(page, { seed: 1, mode: "empty" });
    await surface.open(page, 1);
    const textEmpty = await visibleText(page);
    await page.screenshot({ path: path.join(SHOT_DIR, `${surface.name}-empty.png`), fullPage: false, animations: "disabled" });
    record.emptyStillShows = dataTokens(textEmpty);

    // --- failing ---
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await installMocks(page, { mode: "fail" });
    await surface.open(page, 1);
    const textFail = await visibleText(page);
    await page.screenshot({ path: path.join(SHOT_DIR, `${surface.name}-failing.png`), fullPage: false, animations: "disabled" });
    record.failingStillShows = dataTokens(textFail);

    const data = loadResults();
    data.generatedAt = new Date().toISOString();
    data.surfaces = [...(data.surfaces || []).filter((row) => row.surface !== record.surface), record];
    saveResults(data);

    // Evidence collector: assert only that the surface rendered.
    expect(text1.length).toBeGreaterThan(0);
  });
}
