/**
 * RUN 14 — page and state screenshots for the final audit.
 *
 * For every page: a screenshot at 1918x1080, 1366x768, 1024x768 and 390x844, plus
 * layout/a11y facts (horizontal overflow, images without alt, unlabelled controls,
 * live regions). For four pages: the empty / 500 / 401 / offline / malformed states,
 * again at all four viewports.
 *
 * Everything is mocked; no Supabase, S3 or backend call is made. Output goes to
 * docs/audits/final-check-2-assets/screens/.
 */
import fs from "node:fs";
import path from "node:path";
import { test, expect } from "@playwright/test";
import { installApiMocks } from "../support/mockApi.mjs";

const OUT = path.resolve(process.cwd(), "..", "..", "docs", "audits", "final-check-2-assets", "screens");
fs.mkdirSync(OUT, { recursive: true });

const VIEWPORTS = [
  { width: 1918, height: 1080 },
  { width: 1366, height: 768 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];

const HEALTH = { status: "ok", worker: "online", heartbeatFreshness: "fresh" };
const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const SETTINGS = {
  brand: {
    prohibitedClaims: "cure, permanent cure, 100% cure cystic acne",
    mandatoryCta: "Shop at cosmetics.lk, Link in bio, Available in all stores",
    transformationDisclaimer: "Individual results may vary. For external cosmetic use only.",
  },
  platforms: {
    hookWindowSec: 3, minSceneChanges: 2, targetLufs: "-14.0 LUFS", voiceMusicHeadroom: "+6.0 dB",
    tiktokMaxDuration: "60s max", reelsMaxDuration: "90s max", shortsMaxDuration: "60s max",
  },
  cost: {
    dailySpendCap: 20, monthlyBudgetCeiling: 50, primaryVisionModel: "gemini-3.1-pro-preview",
    transcriptionProvider: "Gemini 3.1 Pro (GEMINI_MODEL_TRANSCRIBE)",
    fallbackPolicy: "Single GEMINI_API_KEY_VIDEO, retried with backoff",
  },
  modelRouting: { visionModel: "gemini-3.1-pro-preview", transcribeModel: "Not set", monthlyBudgetEnforced: false },
};

const HISTORY = {
  jobs: [{
    id: "720171ee-0000-4000-8000-000000000001",
    jobId: "720171ee-0000-4000-8000-000000000002",
    filename: "audit-history.mp4",
    createdAt: "2026-11-01T10:00:00.000Z",
    verdict: "READY",
    mustFixCount: 0,
    status: "completed",
  }],
  nextCursor: null,
};

const PAGES = [
  { name: "dashboard", path: "/", data: [/\/api\/dashboard(\?.*)?$/] },
  { name: "analyzer", path: "/analyzer", data: [/\/api\/analyze\/history(\?.*)?$/, /\/api\/analyze\/active(\?.*)?$/] },
  { name: "competitors", path: "/competitors", data: [/\/api\/competitors(\?.*)?$/, /\/api\/competitors\/ads(\?.*)?$/] },
  { name: "settings", path: "/settings", data: [/\/api\/settings(\?.*)?$/, /\/api\/settings\/competitors(\?.*)?$/, /\/api\/settings\/costs(\?.*)?$/, /\/api\/settings\/keys(\?.*)?$/] },
];

const STATES = [
  { name: "empty", body: (url) => (String(url).includes("/api/analyze/history") ? { jobs: [], nextCursor: null } : {}) },
  { name: "500", status: 500, body: () => ({ error: "Internal server error", requestId: "audit" }) },
  { name: "401", status: 401, body: () => ({ error: "Authentication required" }) },
  { name: "malformed", status: 200, raw: "{not json" },
  { name: "offline", abort: true },
];

async function installBaseline(page, pageName) {
  await installApiMocks(page);
  await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json(HEALTH)));
  await page.route(/\/api\/health(\?.*)?$/, (r) => r.fulfill(json(HEALTH)));
  if (pageName === "settings") {
    await page.route(/\/api\/settings(\?.*)?$/, (r) => (r.request().method() === "POST"
      ? r.fulfill(json({ success: true }))
      : r.fulfill(json(SETTINGS))));
    await page.route(/\/api\/settings\/competitors(\?.*)?$/, (r) => r.fulfill(json({ competitors: [], ownBrands: [] })));
    await page.route(/\/api\/settings\/costs(\?.*)?$/, (r) => r.fulfill(json({ today: 0, month: 0, budget: 5, blocked: false, videos: [] })));
    await page.route(/\/api\/settings\/keys(\?.*)?$/, (r) => r.fulfill(json({ keys: {}, configured: {} })));
    await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (r) => r.fulfill(json({ state: "off" })));
  }
  if (pageName === "analyzer") {
    await page.route(/\/api\/analyze\/history(\?.*)?$/, (r) => r.fulfill(json(HISTORY)));
    await page.route(/\/api\/analyze\/active(\?.*)?$/, (r) => r.fulfill(json({ jobs: [] })));
  }
}

async function facts(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const labelled = (el) => Boolean(
      (el.getAttribute("aria-label") || "").trim()
      || (el.getAttribute("aria-labelledby") || "").trim()
      || (el.textContent || "").trim()
      || (el.getAttribute("title") || "").trim()
      || (el.getAttribute("placeholder") || "").trim()
      || (el.getAttribute("alt") || "").trim(),
    );
    return {
      overflow: doc.scrollWidth > window.innerWidth + 1,
      scrollWidth: doc.scrollWidth,
      innerWidth: window.innerWidth,
      imagesWithoutAlt: [...document.querySelectorAll("img")].filter((img) => !img.hasAttribute("alt")).length,
      unlabelledControls: [...document.querySelectorAll("button, input, select, textarea")].filter((el) => !labelled(el)).length,
      unlabelledDetails: [...document.querySelectorAll("button, input, select, textarea")]
        .filter((el) => !labelled(el))
        .map((el) => ({ tag: el.tagName.toLowerCase(), type: el.getAttribute("type"), id: el.id || null, testid: el.getAttribute("data-testid"), hidden: el.offsetParent === null })),
      liveRegions: document.querySelectorAll('[aria-live], [role="status"], [role="alert"]').length,
      bodyLength: (document.body.innerText || "").trim().length,
    };
  });
}

async function capture(page, record, label) {
  await page.waitForTimeout(250);
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(150);
    const file = `${label}-${viewport.width}x${viewport.height}.png`;
    await page.screenshot({ path: path.join(OUT, file), fullPage: true });
    record.shots.push(file);
    record.facts.push({ viewport: `${viewport.width}x${viewport.height}`, ...(await facts(page)) });
  }
}

test.describe.configure({ mode: "serial" });

test("public pages at every viewport", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const record = { page: "login+forgot-password", shots: [], facts: [] };
  for (const name of ["login", "forgot-password"]) {
    await page.goto(`/${name}`);
    await expect(page.locator("body")).not.toHaveText("");
    await capture(page, record, name);
  }
  await context.close();
  fs.writeFileSync(path.join(OUT, "public-pages.json"), JSON.stringify(record, null, 2));
});

for (const target of PAGES) {
  test(`${target.name}: normal page at every viewport`, async ({ page }) => {
    await installBaseline(page, target.name);
    await page.goto(target.path);
    await expect(page.locator("body")).not.toHaveText("");
    const record = { page: target.name, state: "normal", shots: [], facts: [] };
    await capture(page, record, target.name);
    fs.writeFileSync(path.join(OUT, `page-${target.name}.json`), JSON.stringify(record, null, 2));
  });
}

for (const target of PAGES) {
  test(`${target.name}: empty / 500 / 401 / offline / malformed`, async ({ page }) => {
    await installBaseline(page, target.name);
    const records = [];
    for (const state of STATES) {
      let handler;
      if (state.abort) {
        handler = (route) => route.abort();
      } else if (state.raw) {
        handler = (route) => route.fulfill({ status: 200, contentType: "application/json", body: state.raw });
      } else {
        handler = (route) => route.fulfill(json(state.body(route.request().url()), state.status || 200));
      }
      // Register last so this handler wins over the baseline for the data endpoints.
      for (const pattern of target.data) await page.route(pattern, handler);

      await page.goto(target.path);
      await page.waitForTimeout(600);
      const record = { page: target.name, state: state.name, url: page.url(), shots: [], facts: [], text: await page.locator("body").innerText() };
      await capture(page, record, `${target.name}-${state.name}`);
      records.push(record);

      for (const pattern of target.data) await page.unroute(pattern, handler);
    }
    fs.writeFileSync(path.join(OUT, `states-${target.name}.json`), JSON.stringify(records, null, 2));
  });
}

test("write the screenshot index", async () => {
  const files = fs.readdirSync(OUT).filter((file) => file.endsWith(".png")).sort();
  const lines = ["# Screenshot index — RUN 14", "", `Generated from ${files.length} PNG files.`, ""];
  for (const file of files) lines.push(`- \`screens/${file}\``);
  fs.writeFileSync(path.join(OUT, "index.md"), `${lines.join("\n")}\n`);
  expect(files.length).toBeGreaterThan(0);
});
