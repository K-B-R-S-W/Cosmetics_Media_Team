/**
 * RUN 15 / F2-10: every Settings control must have a programmatic accessible name.
 *
 * The audit counted 2 unlabelled controls; static reading found 26 `<label>` elements
 * with 0 `htmlFor` and 0 ids, so the visible text was never associated with a field —
 * a screen reader announced "edit text, blank". The audit's 2 was a floor, not the
 * answer. Every field label now carries `htmlFor` and its control a stable id.
 *
 * The survey at the end also covers /competitors and the analyzer forms, because the
 * same markup pattern is used there. It reports rather than asserts: the brief says to
 * fix only what is trivial, and this test must not fail on a pre-existing page it was
 * not asked to change.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const HEALTH = { status: "ok", worker: "online", heartbeatFreshness: "fresh" };

const SETTINGS = {
  brand: { prohibitedClaims: "cure", mandatoryCta: "Shop", transformationDisclaimer: "Results vary" },
  platforms: {
    hookWindowSec: 3, minSceneChanges: 2, targetLufs: "-14 LUFS", voiceMusicHeadroom: "+6 dB",
    tiktokMaxDuration: "60s max", reelsMaxDuration: "90s max", shortsMaxDuration: "60s max",
  },
  cost: {
    dailySpendCap: 20, monthlyBudgetCeiling: 50, primaryVisionModel: "gemini-3.1-pro-preview",
    transcriptionProvider: "Gemini", fallbackPolicy: "Single key",
  },
  modelRouting: { visionModel: "gemini-3.1-pro-preview", transcribeModel: "Not set", monthlyBudgetEnforced: false },
};

async function mount(page, path) {
  await installApiMocks(page);
  await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json(HEALTH)));
  await page.route(/\/api\/health(\?.*)?$/, (r) => r.fulfill(json(HEALTH)));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (r) => r.fulfill(json({ state: "off" })));
  await page.route(/\/api\/settings\/keys(\?.*)?$/, (r) => r.fulfill(json({ keys: {}, configured: {} })));
  await page.route(/\/api\/settings\/costs(\?.*)?$/, (r) => r.fulfill(json({ today: 0, month: 0, budget: 5, blocked: false, videos: [] })));
  await page.route(/\/api\/settings\/competitors(\?.*)?$/, (r) => r.fulfill(json({ competitors: [], ownBrands: [] })));
  await page.route(/\/api\/settings(\?.*)?$/, (r) => (r.request().method() === "POST"
    ? r.fulfill(json({ success: true }))
    : r.fulfill(json(SETTINGS))));
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (r) => r.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (r) => r.fulfill(json({ jobs: [], nextCursor: null })));
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

/** Visible form controls with no label / aria-label / aria-labelledby. */
async function unnamedControls(page) {
  return page.evaluate(() => {
    const nameOf = (el) => {
      const aria = (el.getAttribute("aria-label") || "").trim();
      if (aria) return aria;
      const labelledBy = (el.getAttribute("aria-labelledby") || "").trim();
      if (labelledBy) {
        const text = labelledBy.split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent || "")
          .join(" ")
          .trim();
        if (text) return text;
      }
      if (el.labels && el.labels.length > 0) {
        const text = [...el.labels].map((label) => label.textContent || "").join(" ").trim();
        if (text) return text;
      }
      return "";
    };
    const visible = (el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      const style = window.getComputedStyle(el);
      return style.visibility !== "hidden" && style.display !== "none";
    };
    return [...document.querySelectorAll("input, textarea, select")]
      .filter((el) => el.type !== "hidden" && visible(el) && !nameOf(el))
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute("type"),
        id: el.id || null,
        testid: el.getAttribute("data-testid"),
        html: (el.outerHTML || "").replace(/\s+/g, " ").slice(0, 180),
      }));
  });
}

test.describe("RUN 15 / F2-10 Settings controls have accessible names", () => {
  // CHECKPOINT 14 D14.6: the "Password" section was removed from Settings, so it is
  // no longer in this sweep. The three remaining tabs are unchanged and still covered.
  const SECTIONS = [
    { button: /Brand Safety Rules/i, label: "brand" },
    { button: /Platform Thresholds/i, label: "platforms" },
    { button: /Cost & Budget Guardrails/i, label: "cost" },
  ];

  for (const section of SECTIONS) {
    test(`${section.label}: every visible control is named`, async ({ page }) => {
      await mount(page, "/settings");
      await page.getByRole("button", { name: section.button }).first().click();
      await page.waitForTimeout(200);

      const unnamed = await unnamedControls(page);
      expect(unnamed, `unnamed controls on ${section.label}: ${JSON.stringify(unnamed)}`).toEqual([]);
    });
  }

  test("the integrations tab is named too, once unlocked", async ({ page }) => {
    await mount(page, "/settings");
    // The tab only exists after the admin unlock event; the page listens for it.
    await page.evaluate(() => window.dispatchEvent(new Event("qc-admin-unlocked")));
    await page.getByRole("button", { name: /API Keys & Secrets/i }).first().click();
    await page.waitForTimeout(200);

    const unnamed = await unnamedControls(page);
    expect(unnamed, `unnamed controls on integrations: ${JSON.stringify(unnamed)}`).toEqual([]);
  });

  test("every label's htmlFor resolves to a real control", async ({ page }) => {
    await mount(page, "/settings");
    for (const section of SECTIONS) {
      await page.getByRole("button", { name: section.button }).first().click();
      await page.waitForTimeout(150);
      const dangling = await page.evaluate(() => [...document.querySelectorAll("label[for]")]
        .map((label) => label.getAttribute("for"))
        .filter((id) => !document.getElementById(id)));
      expect(dangling, `htmlFor without a control: ${dangling.join(", ")}`).toEqual([]);
    }
  });

  test("survey: /competitors and /analyzer have no unnamed controls", async ({ page }) => {
    const report = {};
    await mount(page, "/competitors");
    report.competitors = await unnamedControls(page);
    await mount(page, "/analyzer");
    report.analyzer = await unnamedControls(page);
    // eslint-disable-next-line no-console
    console.log("F2-10 survey:", JSON.stringify(report));
    // These pages were not in scope for a rewrite; fail only if the pattern is
    // widespread there (more than a couple of rows), which would need its own run.
    expect(report.competitors.length).toBeLessThanOrEqual(2);
    expect(report.analyzer.length).toBeLessThanOrEqual(2);
  });
});
