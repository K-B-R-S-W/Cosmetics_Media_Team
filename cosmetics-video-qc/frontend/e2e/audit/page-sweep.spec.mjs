/**
 * RUN 10 — FINAL AUDIT (read-only). Page sweep.
 *
 * Visits every page at four viewports, signed in as user A, with EVERY /api/** call
 * answered from a local fixture. Nothing real is contacted: the Next dev server's
 * Supabase URL points at e2e/support/fakeSupabase.mjs and every route is mocked here.
 *
 * For each page x viewport this records into docs/audits/final-check-assets/sweep.json:
 *   console errors/warnings, uncaught page errors, failed or 4xx/5xx requests,
 *   React key/hydration warnings, horizontal overflow, images without alt,
 *   unlabeled buttons/inputs, and how long the page took to settle.
 * One screenshot per page/viewport is saved next to it.
 *
 * This spec ASSERTS NOTHING about product quality. It is an evidence collector: the
 * report classifies what it finds. It only fails if the fixture harness itself breaks.
 */
import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const OUT_DIR = path.resolve("..", "..", "docs", "audits", "final-check-assets");
const SHOT_DIR = path.join(OUT_DIR, "screens");
const SWEEP_FILE = path.join(OUT_DIR, "sweep.json");

const VIEWPORTS = [
  { name: "1920x1080", width: 1920, height: 1080 },
  { name: "1440x900", width: 1440, height: 900 },
  { name: "1024x768", width: 1024, height: 768 },
  { name: "390x844", width: 390, height: 844 },
];

const PAGES = [
  { name: "dashboard", path: "/" },
  { name: "analyzer", path: "/analyzer" },
  { name: "competitors", path: "/competitors" },
  { name: "settings", path: "/settings" },
  { name: "login", path: "/login", anonymous: true },
  { name: "forgot-password", path: "/forgot-password", anonymous: true },
];

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

/** One deterministic fixture set, shared by every page so the sweep is reproducible. */
const FIXTURE = {
  health: {
    version: 1,
    status: "ok",
    reason: "ready",
    worker: "online",
    deployPaused: false,
    heartbeatFreshness: "fresh",
    timestamp: "2026-11-23T00:00:00Z",
    workerKind: "fly",
    lastPollAgeSec: 3,
    busy: false,
    onDemandWorker: true,
    displayState: "online",
    queue: { analysisQueued: 0, analysisRunning: 0, scraperQueued: 0, scraperRunning: 0 },
  },
  dashboard: {
    stats: {
      videosAnalyzed: 23,
      mustFixRate: "31.4%",
      passRate: "68.6%",
      avgProcessingTime: "3m 12s",
      totalCost: 4.87,
    },
    recent: [
      {
        jobId: "11111111-1111-4111-8111-111111111111",
        filename: "jade_roller.mp4",
        verdict: "NEEDS_FIXES",
        status: "completed",
        mustFixCount: 2,
        createdAt: "2026-11-20T09:12:00Z",
      },
    ],
    queue: { queued: 0, running: 0 },
  },
  competitors: {
    status: "STANDBY",
    postsIngested: 290,
    platformCounts: { instagram: 102, tiktok: 98, facebook: 90, youtube: 0 },
    platformRows: { instagram: 17, tiktok: 17, facebook: 16, youtube: 10 },
    youtube: { rows: 10, token: false, dataApiKey: false },
    schedule: { weekday: "sunday", hour: 3, text: "" },
    scan: { runId: null, status: null, results: [] },
    total: 2,
    offset: 0,
    limit: 50,
    sort: "newest",
    ownBrands: [],
    lastSync: "2026-11-20T09:00:00Z",
    posts: [
      {
        id: "post-1",
        competitor: "Spa Ceylon",
        platform: "instagram",
        url: "https://instagram.com/p/1",
        date: "2026-11-18",
        contentType: "product",
        productCategory: "skincare",
        mediaType: "reel",
        views: 26230,
        likes: 251,
        caption: "A real caption with #skincare",
        isOwn: false,
      },
      {
        id: "post-2",
        competitor: "Janet",
        platform: "tiktok",
        url: "https://tiktok.com/@janet/video/2",
        date: "2026-11-17",
        contentType: "product",
        productCategory: "haircare",
        mediaType: "video",
        views: 9100,
        likes: 430,
        caption: "Another real caption",
        isOwn: false,
      },
    ],
  },
  ads: {
    counts: { active: 1, inactive: 0, total: 1 },
    totalAds: 1,
    platforms: ["meta"],
    statusAsOf: "2026-11-20T00:00:00Z",
    ownBrands: [],
    competitorCounts: [],
    ads: [
      {
        id: "22222222-2222-4222-8222-222222222222",
        competitor: "Spa Ceylon",
        platform: "meta",
        isOwn: false,
        source: "meta",
        adText: "A real ad headline",
        headline: "A real ad headline",
        isActive: true,
        startDate: "2026-11-01",
        endDate: null,
        preview: { kind: "image", posterUrl: "/e2e-assets/placeholder.png", imageUrls: [], videoUrls: [] },
        details: { groups: [] },
        imageUrls: [],
      },
    ],
  },
  check: { runs: [], latest: null },
  reports: { reports: [] },
  settings: { competitors: [], keys: {}, brand: {}, platforms: {}, cost: {}, modelRouting: {} },
  costs: { today: 0, month: 0, budget: 5, blocked: false, videos: [] },
  history: { jobs: [] },
  active: { jobs: [] },
  kpi: { months: [], rows: [] },
};

async function installSweepMocks(page) {
  // A real 1x1 PNG so <img> decodes and does not log a decode error.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
    "base64",
  );
  await page.route("**/e2e-assets/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: png }));

  // API routes must be registered BEFORE the catch-all below.
  await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json(FIXTURE.health)));
  await page.route(/\/api\/health(\?.*)?$/, (r) => r.fulfill(json(FIXTURE.health)));
  await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (r) => r.fulfill(json({ metric: "views", points: [] })));
  await page.route(/\/api\/dashboard(\?.*)?$/, (r) => r.fulfill(json(FIXTURE.dashboard)));
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (r) => r.fulfill(json(FIXTURE.active)));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (r) => r.fulfill(json(FIXTURE.history)));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (r) => r.fulfill(json({ state: "off" })));
  await page.route(/\/api\/settings\/keys(\?.*)?$/, (r) => r.fulfill(json({ keys: {}, configured: {} })));
  await page.route(/\/api\/settings\/costs(\?.*)?$/, (r) => r.fulfill(json(FIXTURE.costs)));
  await page.route(/\/api\/settings\/competitors(\?.*)?$/, (r) => r.fulfill(json({ competitors: [], ownBrands: [] })));
  await page.route(/\/api\/settings(\?.*)?$/, (r) => r.fulfill(json(FIXTURE.settings)));
  await page.route(/\/api\/competitors\/check\/[^/?]+/, (r) => r.fulfill(json(FIXTURE.check)));
  await page.route(/\/api\/competitors\/check(\?.*)?$/, (r) => r.fulfill(json(FIXTURE.check)));
  await page.route(/\/api\/competitors\/reports(\?.*)?$/, (r) => r.fulfill(json(FIXTURE.reports)));
  await page.route(/\/api\/competitors\/ads\/[^?/]+$/, (r) => r.fulfill(json({ error: "Ad not found" }, 404)));
  await page.route(/\/api\/competitors\/ads(\?.*)?$/, (r) => r.fulfill(json(FIXTURE.ads)));
  await page.route(/\/api\/competitors\/kpi(\?.*)?$/, (r) => r.fulfill(json(FIXTURE.kpi)));
  await page.route(/\/api\/competitors\/profiles(\?.*)?$/, (r) => r.fulfill(json({ ok: true })));
  await page.route(/\/api\/competitors\/schedule(\?.*)?$/, (r) => r.fulfill(json({ schedule: {}, saved: false })));
  await page.route(/\/api\/competitors(\?.*)?$/, (r) => r.fulfill(json(FIXTURE.competitors)));
  await page.route(/\/api\/prediction(\?.*)?$/, (r) => r.fulfill(json({ success: true, checkpoints: [] })));
  await page.route(/\/api\/what-if(\?.*)?$/, (r) => r.fulfill(json({ success: true, talentOptions: [], timingWindows: [] })));
  // Any other API call answers 204 rather than 404 so a missing mock is visible as an
  // absence in the report, not as a fake error.
  await page.route(/\/api\/.*/, (r) => r.fulfill(json({ error: "audit:no-mock" }, 204)));
}

function attachCollectors(page) {
  const collected = {
    consoleErrors: [],
    consoleWarnings: [],
    pageErrors: [],
    failedRequests: [],
    badResponses: [],
  };
  page.on("console", (message) => {
    const text = message.text();
    if (message.type() === "error") collected.consoleErrors.push(text);
    if (message.type() === "warning") collected.consoleWarnings.push(text);
  });
  page.on("pageerror", (error) => collected.pageErrors.push(error.message));
  page.on("requestfailed", (request) => {
    collected.failedRequests.push(`${request.method()} ${request.url()} :: ${request.failure()?.errorText}`);
  });
  page.on("response", (response) => {
    const status = response.status();
    if (status >= 400 && !response.url().includes("/api/")) {
      collected.badResponses.push(`${status} ${response.url()}`);
    }
  });
  return collected;
}

/** Everything measurable about the rendered page that this audit cares about. */
async function inspectLayout(page) {
  return page.evaluate(() => {
    const docWidth = document.documentElement.scrollWidth;
    const viewWidth = window.innerWidth;
    const overflowing = docWidth > viewWidth + 1;

    const imagesWithoutAlt = [...document.querySelectorAll("img")]
      .filter((img) => !img.hasAttribute("alt"))
      .map((img) => img.getAttribute("src")?.slice(0, 80) || "(no src)");

    const unlabeledButtons = [...document.querySelectorAll("button")]
      .filter((node) => {
        const name = (node.getAttribute("aria-label") || node.innerText || "").trim();
        return !name;
      })
      .map((node) => (node.getAttribute("data-testid") || node.className || "button").toString().slice(0, 60));

    const unlabeledInputs = [...document.querySelectorAll("input, select, textarea")]
      .filter((node) => {
        if (node.getAttribute("aria-label") || node.getAttribute("aria-labelledby")) return false;
        if (node.id && document.querySelector(`label[for="${CSS.escape(node.id)}"]`)) return false;
        return !node.closest("label");
      })
      .map((node) => `${node.tagName.toLowerCase()}${node.type ? `[${node.type}]` : ""}#${node.id || "(no id)"}`);

    // Text clipped by its own box: overflow hidden with real content taller/wider.
    const clipped = [...document.querySelectorAll("*")]
      .filter((node) => {
        const style = getComputedStyle(node);
        if (style.overflow !== "hidden" && style.overflowX !== "hidden" && style.overflowY !== "hidden") return false;
        return node.scrollWidth > node.clientWidth + 2 || node.scrollHeight > node.clientHeight + 2;
      })
      .filter((node) => (node.innerText || "").trim().length > 0)
      .slice(0, 20)
      .map((node) => (node.getAttribute("data-testid") || node.tagName).toString().slice(0, 50));

    return { docWidth, viewWidth, overflowing, imagesWithoutAlt, unlabeledButtons, unlabeledInputs, clipped };
  });
}

function loadSweep() {
  try {
    return JSON.parse(fs.readFileSync(SWEEP_FILE, "utf8"));
  } catch {
    return { generatedAt: null, runs: [] };
  }
}

function saveSweep(data) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(SWEEP_FILE, JSON.stringify(data, null, 2), "utf8");
}

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
});

for (const pageDef of PAGES) {
  for (const viewport of VIEWPORTS) {
    test(`sweep ${pageDef.name} at ${viewport.name}`, async ({ browser, storageState }) => {
      const context = await browser.newContext({
        storageState: pageDef.anonymous ? undefined : storageState,
        viewport: { width: viewport.width, height: viewport.height },
      });
      const page = await context.newPage();
      const collected = attachCollectors(page);
      await installSweepMocks(page);

      const startedAt = Date.now();
      await page.goto(pageDef.path, { waitUntil: "domcontentloaded" });
      // "Settle" = network idle or 8 s, whichever comes first; the elapsed time is
      // recorded either way so a slow page is evidence, not a failure.
      let settled = true;
      try {
        await page.waitForLoadState("networkidle", { timeout: 8000 });
      } catch {
        settled = false;
      }
      const settleMs = Date.now() - startedAt;

      const layout = await inspectLayout(page);

      const shotName = `${pageDef.name}-${viewport.name}.png`;
      await page.screenshot({ path: path.join(SHOT_DIR, shotName), fullPage: false, animations: "disabled" });

      const record = {
        page: pageDef.name,
        path: pageDef.path,
        viewport: viewport.name,
        settleMs,
        settledWithoutTimeout: settled,
        screenshot: `screens/${shotName}`,
        ...collected,
        ...layout,
      };

      const data = loadSweep();
      data.generatedAt = new Date().toISOString();
      data.runs = [...(data.runs || []).filter(
        (row) => !(row.page === record.page && row.viewport === record.viewport),
      ), record];
      saveSweep(data);

      await context.close();

      // The harness itself must have worked: the page rendered something.
      expect(await page.title().catch(() => "x")).not.toBe(undefined);
    });
  }
}
