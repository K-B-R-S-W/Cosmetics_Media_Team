/**
 * RUN 10 — FINAL AUDIT (read-only). State matrix and accessibility (Part D3/D4).
 *
 * Per page, forces each failure/edge state and records what the operator actually
 * sees: a friendly message, a raw error, an infinite spinner, or a crash.
 *
 *   loading (slow 10 s) | empty | API 500 | API 401 | offline | malformed JSON
 *   | missing fields | very long names | Sinhala/unicode names | 100 items
 *
 * Also records keyboard reachability, visible focus, aria-live on async messages and
 * the contrast of muted text. axe-core is NOT a dependency of this project, so the
 * checks here are manual role/label assertions (the report says so).
 *
 * Results go to docs/audits/final-check-assets/state-matrix.json; screenshots to
 * docs/audits/final-check-assets/screens/state/. Nothing real is contacted.
 */
import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const OUT_DIR = path.resolve("..", "..", "docs", "audits", "final-check-assets");
const OUT_FILE = path.join(OUT_DIR, "state-matrix.json");
const SHOT_DIR = path.join(OUT_DIR, "screens", "state");

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);
const SUPA_ICONS = `**/e2e-assets/**`;

/** Error strings that must never reach the operator. */
const LEAK_PATTERNS = [
  /duplicate key value/i,
  /violates .* constraint/i,
  /relation ".*" does not exist/i,
  /syntax error at or near/i,
  /ECONNREFUSED/,
  /ENOTFOUND/,
  /at\s+\w+\s+\(.*:\d+:\d+\)/,      // stack frame
  /\bSELECT\b.*\bFROM\b/i,          // raw SQL
  /SUPABASE_[A-Z_]+/,
  /GEMINI_[A-Z_]+/,
  /S3_[A-Z_]+/,
];

function leaksIn(text) {
  const found = [];
  for (const pattern of LEAK_PATTERNS) {
    const match = text.match(pattern);
    if (match) found.push(match[0].slice(0, 120));
  }
  return found;
}

const HEALTH_OK = { status: "ok", worker: "online", heartbeatFreshness: "fresh", onDemandWorker: false };

async function baseMocks(page) {
  await page.route(SUPA_ICONS, (r) => r.fulfill({ status: 200, contentType: "image/png", body: png }));
  await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json(HEALTH_OK)));
  await page.route(/\/api\/health(\?.*)?$/, (r) => r.fulfill(json(HEALTH_OK)));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (r) => r.fulfill(json({ state: "off" })));
  await page.route(/\/api\/prediction(\?.*)?$/, (r) => r.fulfill(json({ success: true, checkpoints: [] })));
  await page.route(/\/api\/what-if(\?.*)?$/, (r) => r.fulfill(json({ success: true, talentOptions: [], timingWindows: [] })));
}

const EMPTY = {
  dashboard: { stats: {}, recent: [], queue: {} },
  competitors: {
    status: "STANDBY", posts: [], total: 0, platformCounts: {}, platformRows: {},
    youtube: { rows: 0, token: false, dataApiKey: false },
    schedule: { weekday: "sunday", hour: 3, text: "" }, scan: { results: [] }, ownBrands: [], lastSync: null,
  },
  settings: { brand: {}, platforms: {}, cost: {}, modelRouting: {} },
  history: { jobs: [] },
  active: { jobs: [] },
  ads: { ads: [], counts: {}, totalAds: 0, platforms: [] },
};

// ---------------------------------------------------------------- fixtures (set 1)
const POSTS = [
  {
    id: "post-1", competitor: "Spa Ceylon", platform: "instagram", url: "https://instagram.com/p/1",
    date: "2026-11-18", contentType: "product", productCategory: "skincare", mediaType: "reel",
    views: 26230, likes: 251, caption: "A real caption with #skincare", isOwn: false,
  },
];

function manyPosts(n) {
  return Array.from({ length: n }, (_, index) => ({
    id: `post-${index}`,
    competitor: `Brand ${index}`,
    platform: index % 2 ? "tiktok" : "instagram",
    url: `https://instagram.com/p/${index}`,
    date: "2026-11-18",
    contentType: "product",
    productCategory: "skincare",
    mediaType: "reel",
    views: 100 + index,
    likes: index,
    caption: `Caption number ${index}`,
    isOwn: false,
  }));
}

function competitorsBody(posts) {
  return {
    ...EMPTY.competitors,
    posts,
    total: posts.length,
    platformCounts: { instagram: posts.length, tiktok: 0, facebook: 0, youtube: 0 },
    platformRows: { instagram: 17, tiktok: 0, facebook: 0, youtube: 0 },
  };
}

const LONG_NAME = "A".repeat(240);
const SINHALA = "ශ්‍රී ලංකා සුන්දරත්ව ආයතනය (Sinhala brand)";
const UNICODE = "Bräun—Körperpflege ✓ 日本";

/**
 * Install one page's mocks in a given mode. `mode` is the state under test.
 * Every route the page needs is answered so the ONLY variable is the state.
 */
async function mockPage(page, pageName, mode) {
  await baseMocks(page);

  const fail = (r) => r.fulfill(json({ error: "Internal server error", requestId: "audit" }, 500));
  const unauth = (r) => r.fulfill(json({ error: "Authentication required" }, 401));
  const malformed = (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{not json" });
  const offline = (r) => r.abort("internetdisconnected");
  const slow = (r) => new Promise((resolve) => setTimeout(() => resolve(r.fulfill(json({}))), 10000));

  const applyMode = async (matcher, goodBody) => {
    if (mode === "500") return page.route(matcher, fail);
    if (mode === "401") return page.route(matcher, unauth);
    if (mode === "malformed") return page.route(matcher, malformed);
    if (mode === "offline") return page.route(matcher, offline);
    if (mode === "slow") return page.route(matcher, slow);
    return page.route(matcher, (r) => r.fulfill(json(goodBody)));
  };

  if (pageName === "dashboard") {
    await applyMode(/\/api\/dashboard\/growth(\?.*)?$/, { points: [] });
    await applyMode(/\/api\/dashboard(\?.*)?$/, mode === "empty" ? EMPTY.dashboard : {
      stats: { videosAnalyzed: 23, mustFixRate: "31.4%", passRate: "68.6%", avgProcessingTime: "3m 12s", totalCost: 4.87 },
      recent: [{ jobId: "11111111-1111-4111-8111-111111111111", filename: "jade_roller.mp4", verdict: "NEEDS_FIXES", status: "completed", mustFixCount: 2, createdAt: "2026-11-20T09:12:00Z" }],
      queue: {},
    });
  }

  if (pageName === "competitors") {
    await applyMode(/\/api\/competitors\/check(\?.*)?$/, { runs: [], latest: null });
    await applyMode(/\/api\/competitors\/reports(\?.*)?$/, { reports: [] });
    await applyMode(/\/api\/competitors\/ads(\?.*)?$/, EMPTY.ads);
    await applyMode(/\/api\/competitors\/kpi(\?.*)?$/, { months: [], rows: [] });
    await applyMode(/\/api\/competitors\/schedule(\?.*)?$/, { schedule: {}, saved: false });
    await applyMode(/\/api\/competitors(\?.*)?$/, mode === "empty" ? competitorsBody([])
      : mode === "long-name" ? competitorsBody([{ ...POSTS[0], competitor: LONG_NAME }])
        : mode === "unicode" ? competitorsBody([{ ...POSTS[0], competitor: SINHALA }, { ...POSTS[0], id: "post-2", competitor: UNICODE }])
          : mode === "100-items" ? competitorsBody(manyPosts(100))
            : competitorsBody(POSTS));
  }

  if (pageName === "settings") {
    await applyMode(/\/api\/settings\/keys(\?.*)?$/, { keys: {} });
    await applyMode(/\/api\/settings\/costs(\?.*)?$/, { today: 0, month: 0, budget: 5, videos: [] });
    await applyMode(/\/api\/settings\/competitors(\?.*)?$/, { competitors: [], ownBrands: [] });
    await applyMode(/\/api\/settings(\?.*)?$/, EMPTY.settings);
  }

  if (pageName === "analyzer") {
    await applyMode(/\/api\/analyze\/active(\?.*)?$/, EMPTY.active);
    await applyMode(/\/api\/analyze\/history(\?.*)?$/, mode === "empty" ? EMPTY.history : {
      jobs: [{
        id: "report-1", job_id: "11111111-1111-4111-8111-111111111111", video_id: "video-1",
        verdict: "NEEDS_FIXES", status: "completed", must_fix_count: 2, pdf_key: null,
        created_at: "2026-11-04T09:30:00Z",
        videos: { filename: mode === "long-name" ? `${LONG_NAME}.mp4` : mode === "unicode" ? `${SINHALA}.mp4` : "jade_roller.mp4" },
        analysis_jobs: { target_platforms: ["tiktok"], status: "completed", created_at: "2026-11-04T09:30:00Z", created_by_email: "media@media.cosmetics.lk" },
      }],
    });
  }
}

async function visibleText(page) {
  return page.evaluate(() => (document.body.innerText || "").replace(/\s+/g, " ").trim());
}

function loadResults() {
  try {
    return JSON.parse(fs.readFileSync(OUT_FILE, "utf8"));
  } catch {
    return { generatedAt: null, states: [], a11y: [] };
  }
}

function saveResults(data) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(data, null, 2), "utf8");
}

/**
 * Is the page showing a message, a spinner, or a crash? A spinner with no text after
 * 12 s is an infinite spinner, which is the failure mode this records.
 */
async function classify(page) {
  return page.evaluate(() => {
    const text = (document.body.innerText || "").replace(/\s+/g, " ").trim();
    const spinners = document.querySelectorAll(
      '[class*="spin"], [class*="Spinner"], [data-testid*="loading"], [aria-busy="true"]',
    ).length;
    const errorPanel = document.querySelectorAll('[data-testid*="error"], [role="alert"]').length;
    const liveRegions = [...document.querySelectorAll("[aria-live]")].map((node) => ({
      live: node.getAttribute("aria-live"),
      text: (node.innerText || "").slice(0, 120),
    }));
    const retry = [...document.querySelectorAll("button")].some((node) => /retry|try again|reload/i.test(node.innerText || ""));
    return { textLength: text.length, text: text.slice(0, 2000), spinners, errorPanel, liveRegions, retry };
  });
}

const PAGES = [
  { name: "dashboard", path: "/" },
  { name: "competitors", path: "/competitors" },
  { name: "settings", path: "/settings" },
  { name: "analyzer", path: "/analyzer" },
];

const MODES = [
  "empty", "500", "401", "offline", "slow", "malformed", "long-name", "unicode", "100-items",
];

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
});

for (const pageDef of PAGES) {
  for (const mode of MODES) {
    test(`${pageDef.name} under ${mode}`, async ({ page }) => {
      const consoleErrors = [];
      page.on("console", (message) => {
        if (message.type() === "error") consoleErrors.push(message.text().slice(0, 300));
      });
      const pageErrors = [];
      page.on("pageerror", (error) => pageErrors.push(error.message.slice(0, 300)));

      await mockPage(page, pageDef.name, mode);

      const started = Date.now();
      await page.goto(pageDef.path, { waitUntil: "domcontentloaded" });
      // Wait long enough for a slow (10 s) API to answer, then record.
      await page.waitForTimeout(mode === "slow" ? 12000 : 2500);
      const elapsedMs = Date.now() - started;

      const state = await classify(page);
      const leaks = leaksIn(state.text);

      const shotName = `${pageDef.name}-${mode}.png`;
      await page.screenshot({ path: path.join(SHOT_DIR, shotName), fullPage: false, animations: "disabled" });

      const record = {
        page: pageDef.name,
        mode,
        elapsedMs,
        screenshot: `screens/state/${shotName}`,
        consoleErrors,
        pageErrors,
        leaks,
        infiniteSpinner: state.spinners > 0 && state.textLength < 40,
        hasFriendlyMessage: state.errorPanel > 0 || state.retry,
        retry: state.retry,
        ...state,
      };

      const data = loadResults();
      data.generatedAt = new Date().toISOString();
      data.states = [...(data.states || []).filter((row) => !(row.page === record.page && row.mode === record.mode)), record];
      saveResults(data);

      // No raw internals may reach the operator, and the page may not crash.
      expect(pageErrors, `${pageDef.name}/${mode} threw`).toEqual([]);
      expect(leaks, `${pageDef.name}/${mode} leaked internals`).toEqual([]);
    });
  }
}

// ---------------------------------------------------------------------------
// D4 — keyboard, focus, aria-live, muted-text contrast.
// ---------------------------------------------------------------------------

test("keyboard reachability, visible focus and aria-live on every page", async ({ page }) => {
  for (const pageDef of PAGES) {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await mockPage(page, pageDef.name, "empty");
    await page.route(/\/api\/.*/, (r) => r.fulfill(json({ ok: true, jobs: [], runs: [], reports: [], ads: [], keys: {} })));
    await page.goto(pageDef.path, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1500);

    // Tab through the first 25 stops and record whether each shows a visible focus ring.
    const stops = [];
    for (let index = 0; index < 25; index += 1) {
      await page.keyboard.press("Tab");
      const stop = await page.evaluate(() => {
        const node = document.activeElement;
        if (!node || node === document.body) return null;
        const style = getComputedStyle(node);
        const outlineVisible = style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0;
        const shadowVisible = style.boxShadow && style.boxShadow !== "none";
        const borderChanged = style.borderColor && style.borderColor !== "rgba(0, 0, 0, 0)";
        return {
          tag: node.tagName.toLowerCase(),
          label: (node.getAttribute("aria-label") || node.innerText || node.getAttribute("name") || "").trim().slice(0, 60),
          hasVisibleFocus: Boolean(outlineVisible || shadowVisible || borderChanged),
        };
      });
      if (stop) stops.push(stop);
    }

    const a11y = await page.evaluate(() => {
      const liveRegions = [...document.querySelectorAll("[aria-live]")].length;
      const mutedColours = [...document.querySelectorAll("*")]
        .map((node) => getComputedStyle(node).color)
        .filter((colour) => colour === "rgb(107, 114, 128)" || colour === "rgb(148, 163, 184)")
        .length;
      const roles = [...document.querySelectorAll("[role]")].map((node) => node.getAttribute("role"));
      return { liveRegions, mutedColours, roleCounts: roles.reduce((acc, role) => ({ ...acc, [role]: (acc[role] || 0) + 1 }), {}) };
    });

    const data = loadResults();
    data.generatedAt = new Date().toISOString();
    data.a11y = [...(data.a11y || []).filter((row) => row.page !== pageDef.name), {
      page: pageDef.name,
      tabStops: stops.length,
      withoutVisibleFocus: stops.filter((stop) => !stop.hasVisibleFocus).map((stop) => `${stop.tag}:${stop.label}`),
      ...a11y,
    }];
    saveResults(data);

    expect(stops.length).toBeGreaterThan(0);
  }
});
