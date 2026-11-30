/**
 * Visual evidence for the six UI-only fixes, at 1440 / 820 / 390.
 *
 * This spec REPORTS layout facts (overflow, alignment, wrapping, card count) and
 * writes screenshots under test-results/screens/ui-fixes. It does not replace the
 * targeted regression assertions, which live in the specs they belong to:
 *
 *   dashboard-calibration-p31  -> top-post links have computed text-decoration none
 *   dashboard-reports-ui       -> the two count columns share an x-offset per row
 *   product-intel-*            -> two cards only, no "n=" sample count
 *   organic-feed-p6            -> exactly one "scheduler may not be running"
 *   settings-p19               -> no UUID prefix in a cost-table VIDEO cell
 *
 * Runs on the mock harness: no live Supabase, worker or Apify data is involved.
 */
import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

import { installApiMocks } from "./support/mockApi.mjs";
import { POSTS_RESPONSE } from "./support/fixtures.mjs";

const OUT = path.resolve("test-results", "screens", "ui-fixes");
fs.mkdirSync(OUT, { recursive: true });

const WIDTHS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "820", width: 820, height: 1000 },
  { name: "390", width: 390, height: 844 },
];

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

const LONG_REPORT_NAME =
  "AQPu1XPTPUf7IGuxPxuGfdaCZeQ2agihEGzzE-ojoMujGTy0FXEWQqwuAB4G3pN_8mi_g5RauWwk6ADBzJVUsjc9APTB66PVCPxSoxV7U-rXsQ.mp4";
const LONG_COST_NAME =
  "08fecbc8-d130-4c2a-9c4e-2f2b7c8f2914_jade_roller_with_a_deliberately_long_unbroken_name.mp4";

const report = (index, filename, verdict, mustFix, recommended, status = "completed") => ({
  id: `ui-report-${index}`,
  videoId: `video-${index}-0000-0000-0000-000000000000`,
  filename,
  verdict,
  status,
  mustFix,
  recommended,
  date: "2026-11-20T10:30:00Z",
});

const REPORTS = [
  report(1, "short-pass.mp4", "READY", 0, 0),
  report(2, "needs-fixes.mp4", "NEEDS_FIXES", 3, 2),
  report(3, LONG_REPORT_NAME, "STRATEGIC_REVIEW", 0, 0),
  report(4, "unknown-verdict.mp4", "SOMETHING_NEW", 0, 1),
  report(5, "zero-fix-rows.mp4", "NEEDS_FIXES", 0, 4, "degraded"),
];

const rows = [
  { account: "Spa Ceylon", platform: "instagram", platformLabel: "Instagram", isOwn: false, followers: 20000, postsPerWeek: 3.2, engagementPerView: 0.021, rank: 1, reels: 20, topReels: [] },
  {
    account: "Cosmetics.lk", platform: "instagram", platformLabel: "Instagram", isOwn: true,
    followers: 14000, postsPerWeek: 5.1, engagementPerView: 0.035, rank: 2, reels: 30,
    topReels: [
      { url: "https://instagram.com/p/1", caption: "Glow serum", views: 12000, platform: "instagram" },
      { url: "https://instagram.com/p/2", caption: "Jade roller routine for puffy morning skin — the full three step", views: 8400, platform: "instagram" },
      { url: "https://instagram.com/p/3", caption: "Retinol night", views: 6100, platform: "instagram" },
    ],
  },
  { account: "Janet", platform: "tiktok", platformLabel: "TikTok", isOwn: false, followers: 8000, postsPerWeek: 2.4, engagementPerView: 0.012, rank: 3, reels: 12, topReels: [] },
];

const DASHBOARD = {
  videosAnalyzed: 128, mustFixRate: "6.2%", avgQcScore: "82%", calibrationMape: "--",
  asOf: "2026-11-20T11:00:00Z", presenters: [],
  leaderboard: { rows, total: rows.length, accounts: rows.length, metric: "followers" },
  recentReports: REPORTS,
};

// The endpoint still returns biggest_gaps/latest_changes: the UI must ignore them.
const PI_PAYLOAD = {
  available: true,
  as_of: "29 Nov, 10:03",
  biggest_gaps: [
    { product: "Aveeno Baby Bubble Bath 568ml", store: "essentials.lk", our_price: 6000, their_price: 10750, gap_pct: 79.2, gap_lkr: 4750 },
  ],
  latest_changes: [
    { product: "CeraVe Moisturizing Cream 539g", store: "watsans.lk", change: "sold out", at: "26 Nov 17:11" },
  ],
  brands: [
    {
      brand: "loreal", our_rank: 1, stores_carrying: 6, our_products: 197,
      stores: [
        { store: "essentials.lk", in_stock: 120, out_of_stock: 20, total: 140, is_own: false },
        { store: "cosmetics.lk", in_stock: 190, out_of_stock: 7, total: 197, is_own: true },
      ],
    },
    {
      brand: "cerave", our_rank: 3, stores_carrying: 9, our_products: 12,
      stores: [{ store: "watsans.lk", in_stock: 20, out_of_stock: 2, total: 22, partial_scan: true, is_own: false }],
    },
  ],
  store_gaps: [
    { store: "essentials.lk", median_gap_pct: -3.2, samples: 330, partial_scan: false },
    { store: "libertystore.lk", median_gap_pct: -1.7, samples: 565, partial_scan: true },
    { store: "watsans.lk", median_gap_pct: 4.1, samples: 96, partial_scan: false },
  ],
  store_gaps_hidden: 1,
  counts: { accepted_matches: 1767 },
};

async function openDashboard(page) {
  await installApiMocks(page);
  await page.route(/\/api\/product-intel\/dashboard/, (route) => route.fulfill(json(PI_PAYLOAD)));
  await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (route) => route.fulfill(json({ windows: { "7": [], "30": [] }, postsWithHistory: 0 })));
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json(DASHBOARD)));
  await page.goto("/");
  await expect(page.getByTestId("dash-report-row").first()).toBeVisible({ timeout: 20000 });
}

test("1 + 4: top posts (default, hover, focus) and the aligned report counts", async ({ page }) => {
  await openDashboard(page);
  const top = page.getByTestId("where-we-stand-top-posts");
  const reports = page.locator("div.glass-panel", {
    has: page.getByRole("heading", { name: "Recent Video Quality Reports" }),
  }).last();

  for (const viewport of WIDTHS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.waitForTimeout(200);

    await top.scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await top.screenshot({ path: path.join(OUT, `top-posts-default-${viewport.name}.png`), animations: "disabled" });
    await top.locator("a").nth(1).hover();
    await page.waitForTimeout(250);
    await top.screenshot({ path: path.join(OUT, `top-posts-hover-${viewport.name}.png`), animations: "disabled" });
    await top.locator("a").nth(1).focus();
    await page.waitForTimeout(200);
    await top.screenshot({ path: path.join(OUT, `top-posts-focus-${viewport.name}.png`), animations: "disabled" });

    const topAudit = await page.evaluate(() => {
      const wrap = document.querySelector('[data-testid="where-we-stand-top-posts"]');
      const links = [...wrap.querySelectorAll("a")];
      const box = wrap.getBoundingClientRect();
      return {
        decoration: links.map((a) => getComputedStyle(a).textDecorationLine),
        rowsOutside: links.filter((a) => {
          const r = a.getBoundingClientRect();
          return r.right > box.right + 1 || r.left < box.left - 1;
        }).length,
        pillarWraps: links.map((a) => {
          const pill = a.querySelector(".dash-toppost-views");
          return pill.scrollWidth > pill.clientWidth + 1;
        }),
      };
    });
    console.log(`top-posts ${viewport.name}`, JSON.stringify(topAudit));
    expect(topAudit.decoration.every((value) => value === "none"), `underlines: ${topAudit.decoration}`).toBe(true);
    expect(topAudit.rowsOutside, "a top-post row escapes the card").toBe(0);
    expect(topAudit.pillarWraps.some(Boolean), "a views pill wrapped").toBe(false);

    await reports.scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await reports.screenshot({ path: path.join(OUT, `recent-reports-${viewport.name}.png`), animations: "disabled" });

    const countsAudit = await page.evaluate(() => {
      const counts = [...document.querySelectorAll('[data-testid="dash-report-counts"]')];
      const columns = counts.map((el) => {
        const [fix, rec] = el.children;
        return [Math.round(fix.getBoundingClientRect().x), Math.round(rec.getBoundingClientRect().x)];
      });
      return {
        fixColumns: [...new Set(columns.map((c) => c[0]))],
        recColumns: [...new Set(columns.map((c) => c[1]))],
        text: counts[1] ? counts[1].innerText : "",
      };
    });
    console.log(`counts ${viewport.name}`, JSON.stringify(countsAudit));
    expect(countsAudit.fixColumns.length, `Must-Fix column not aligned: ${countsAudit.fixColumns}`).toBe(1);
    expect(countsAudit.recColumns.length, `Recommended column not aligned: ${countsAudit.recColumns}`).toBe(1);
    expect(countsAudit.text, "the bullet should be gone").not.toContain("•");
  }

  // One overflow check for the whole Dashboard at each width.
  for (const viewport of WIDTHS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.waitForTimeout(150);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(overflow, `the Dashboard scrolls sideways at ${viewport.name}`).toBe(false);
  }
});

test("2 + 3: two equal-height cards and no n= sample count", async ({ page }) => {
  await openDashboard(page);
  const section = page.getByTestId("pi-dashboard-section");
  await section.scrollIntoViewIfNeeded();
  await expect(section.getByText("Price gap by store")).toBeVisible({ timeout: 20000 });

  for (const viewport of WIDTHS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.waitForTimeout(250);
    await section.scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await section.screenshot({ path: path.join(OUT, `pi-two-cards-${viewport.name}.png`), animations: "disabled" });

    const audit = await page.evaluate(() => {
      const node = document.querySelector('[data-testid="pi-dashboard-section"]');
      const cards = [...node.querySelectorAll(".glass-panel")];
      const box = node.getBoundingClientRect();
      return {
        cards: cards.length,
        heights: cards.map((card) => Math.round(card.getBoundingClientRect().height)),
        clipping: [...node.querySelectorAll("div, span, a, button")].filter((child) => {
          const r = child.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return false;
          return r.right > box.right + 2 || r.left < box.left - 2;
        }).length,
        hasSampleCount: /·\s*n=/.test(node.textContent || ""),
        hasHiddenNote: /store hidden: fewer than 5 verified pairs/.test(node.textContent || ""),
        hasPartialScan: /partial scan/.test(node.textContent || ""),
      };
    });
    console.log(`pi ${viewport.name}`, JSON.stringify(audit));
    expect(audit.cards, "the section should render exactly two cards").toBe(2);
    expect(audit.heights[0], `cards unequal at ${viewport.name}: ${audit.heights}`).toBe(audit.heights[1]);
    expect(audit.clipping, "a card child escapes the section").toBe(0);
    expect(audit.hasSampleCount, "the n= sample count is still rendered").toBe(false);
    // The suffixes the change had to keep.
    expect(audit.hasHiddenNote, "the hidden-store note is missing").toBe(true);
    expect(audit.hasPartialScan, "the partial-scan suffix is missing").toBe(true);
  }
});

test("5: Competitor Intel renders exactly one stale-sync warning", async ({ page }) => {
  const stale = { ...POSTS_RESPONSE, lastSync: "2026-09-01T00:00:00Z", lastRun: "2026-09-01T00:00:00Z" };
  await installApiMocks(page, { posts: stale });
  await page.goto("/competitors");
  await expect(page.getByTestId("stale-sync-note")).toBeVisible({ timeout: 20000 });

  for (const viewport of WIDTHS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.waitForTimeout(250);
    const banner = page.getByTestId("stale-sync-note");
    await banner.scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await page.evaluate(() => {
      document.querySelector('[data-testid="stale-sync-note"]').scrollIntoView({ block: "center" });
    });
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(OUT, `stale-region-${viewport.name}.png`), animations: "disabled" });
    await banner.screenshot({ path: path.join(OUT, `stale-banner-${viewport.name}.png`), animations: "disabled" });

    const audit = await page.evaluate(() => {
      const matches = [...document.querySelectorAll("*")].filter(
        (el) => el.children.length === 0 && /scheduler may not be running/i.test(el.textContent || ""),
      );
      return {
        warnings: matches.length,
        texts: matches.map((el) => el.textContent.trim()),
        staleInline: document.querySelectorAll('[data-testid="schedule-stale-text"]').length,
        scheduleVisible: Boolean(document.querySelector('[data-testid="schedule-status-text"]')),
      };
    });
    console.log(`stale ${viewport.name}`, JSON.stringify(audit));
    expect(audit.warnings, `warnings rendered: ${JSON.stringify(audit.texts)}`).toBe(1);
    expect(audit.staleInline, "the inline duplicate is still rendered").toBe(0);
    expect(audit.scheduleVisible, "the schedule status text must stay").toBe(true);
  }
});

test("6: the per-video cost table dedupes the UUID and keeps its columns unwrapped", async ({ page }) => {
  await page.route(/\/api\/settings(\?.*)?$/, (route) => route.fulfill(json({
    brand: { prohibitedClaims: "cure", mandatoryCta: "Shop", transformationDisclaimer: "Results vary" },
    platforms: { hookWindowSec: 3, minSceneChanges: 2, targetLufs: "-14.0 LUFS", voiceMusicHeadroom: "+6.0 dB", tiktokMaxDuration: "60s max", reelsMaxDuration: "90s max", shortsMaxDuration: "60s max" },
    cost: { dailySpendCap: 20, monthlyBudgetCeiling: 50, primaryVisionModel: "gemini-3.1-pro-preview", transcriptionProvider: "gemini-2.5-flash", fallbackPolicy: "Single key" },
    modelRouting: { visionModel: "gemini-3.1-pro-preview", transcribeModel: "gemini-2.5-flash", fallbackPolicy: "Single key", monthlyBudgetEnforced: false },
  })));
  await page.route(/\/api\/settings\/competitors(\?.*)?$/, (route) => route.fulfill(json([])));
  await page.route(/\/api\/settings\/costs(\?.*)?$/, (route) => route.fulfill(json({
    todayTotalUsd: 0.12, monthTotalUsd: 1.4, dailyBudgetUsd: 20, remainingUsd: 19.88, budgetReached: false,
    perVideo: [
      { jobId: "12345678-abcd-0000-0000-000000000000", filename: LONG_COST_NAME, calls: 7, costUsd: 0.5261 },
      { jobId: "87654321-abcd-0000-0000-000000000000", filename: "9e1c1f2a-0000-4000-8000-000000000001_glow_serum.mp4", calls: 123, costUsd: 12.3456 },
      { jobId: "unattributed", filename: "unattributed", calls: 2, costUsd: 0.1234 },
    ],
    total: 0, rows: [],
  })));
  await page.addInitScript(() => { window.__qc_admin_unlocked = true; });
  await page.goto("/settings");
  await page.getByRole("button", { name: /Cost & Budget Guardrails/i }).click();
  const table = page.locator("table").first();
  await expect(table).toBeVisible({ timeout: 20000 });

  for (const viewport of WIDTHS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.waitForTimeout(250);
    await table.scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await table.screenshot({ path: path.join(OUT, `cost-table-${viewport.name}.png`), animations: "disabled" });

    const audit = await page.evaluate(() => {
      const tbl = document.querySelector("table");
      const bodyRows = [...tbl.querySelectorAll("tbody tr")];
      const wrapper = tbl.parentElement;
      return {
        documentOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        uuidInVideo: bodyRows.filter((tr) => /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(tr.children[0].textContent.trim())).length,
        names: bodyRows.map((tr) => tr.children[0].textContent.trim()),
        titles: bodyRows.map((tr) => tr.children[0].getAttribute("title")),
        callsHeights: bodyRows.map((tr) => Math.round(tr.children[2].getBoundingClientRect().height)),
        costHeights: bodyRows.map((tr) => Math.round(tr.children[3].getBoundingClientRect().height)),
        costTexts: bodyRows.map((tr) => tr.children[3].textContent.trim()),
        headerAlign: [...tbl.querySelectorAll("th")].map((th) => getComputedStyle(th).textAlign),
        tableScrolls: wrapper.scrollWidth > wrapper.clientWidth,
      };
    });
    console.log(`cost ${viewport.name}`, JSON.stringify(audit));
    expect(audit.documentOverflow, `the Settings page scrolls sideways at ${viewport.name}`).toBe(false);
    expect(audit.uuidInVideo, `a UUID prefix is shown: ${JSON.stringify(audit.names)}`).toBe(0);
    expect(audit.names[0]).toBe("jade_roller_with_a_deliberately_long_unbroken_name.mp4");
    expect(audit.titles[0]).toBe(audit.names[0]);
    expect(audit.names[2], "a name without a prefix is untouched").toBe("unattributed");
    // CALLS and COST share padding and font size, so a wrapped "$0.5261" would
    // make the COST cell taller than the CALLS cell beside it.
    for (let index = 0; index < audit.callsHeights.length; index += 1) {
      expect(audit.costHeights[index], `COST cell ${index} wrapped: ${audit.costTexts[index]}`).toBe(audit.callsHeights[index]);
    }
    expect(audit.costTexts.every((text) => /^\$\d+\.\d{4}$/.test(text)), `cost formatting: ${audit.costTexts}`).toBe(true);
    expect(audit.headerAlign, "CALLS and COST headers should be right-aligned").toEqual(["left", "left", "right", "right"]);
    // Narrow screens scroll inside the box rather than crushing the columns.
    expect(audit.tableScrolls, `the cost table should scroll inside its box at ${viewport.name}`).toBe(viewport.width < 560);
  }
});
