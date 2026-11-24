/**
 * RUN 14 — evidence for two findings, each with a control.
 *
 * 1. Settings: a failed load leaves DEFAULT_SETTINGS on screen, and Save posts the
 *    whole object. The captured POST body is the evidence that saving after a failed
 *    load would overwrite every stored field with the hard-coded defaults.
 *    Control: after a SUCCESSFUL load with a custom value, the same button posts the
 *    custom value, so the assertion can tell the two cases apart.
 *
 * 2. Analyzer history: the FIRST page of history handles a 401 (redirect, F-06), but
 *    "Load older" does not call handleUnauthorized. Control: the initial 401 redirects;
 *    the load-more 401 paints the API's "Authentication required" inline.
 *
 * All APIs are mocked. Nothing touches Supabase, S3 or the backend.
 */
import { test, expect } from "@playwright/test";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const DEFAULT_CLAIM = "cure, permanent cure, 100% cure cystic acne, clinical medicine, instant overnight cure";
const CUSTOM_CLAIM = "AUDIT CUSTOM CLAIM: no prescription needed";

const HEALTH = { status: "ok", worker: "online", heartbeatFreshness: "fresh" };
const COSTS = { today: 0, month: 0, budget: 5, blocked: false, videos: [] };

async function mountSettings(page, { settingsBody, settingsStatus = 200, onPost }) {
  await page.route(/\/api\/settings\/keys(\?.*)?$/, (r) => r.fulfill(json({ keys: {}, configured: {} })));
  await page.route(/\/api\/settings\/costs(\?.*)?$/, (r) => r.fulfill(json(COSTS)));
  await page.route(/\/api\/settings\/competitors(\?.*)?$/, (r) => r.fulfill(json({ competitors: [], ownBrands: [] })));
  await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json(HEALTH)));
  await page.route(/\/api\/health(\?.*)?$/, (r) => r.fulfill(json(HEALTH)));
  await page.route(/\/api\/settings(\?.*)?$/, async (route) => {
    if (route.request().method() === "POST") {
      onPost(route.request().postDataJSON());
      return route.fulfill(json({ success: true }));
    }
    if (settingsBody === undefined) {
      return route.fulfill(json({ error: "Internal server error", requestId: "audit" }, settingsStatus));
    }
    return route.fulfill(json(settingsBody));
  });
  await page.goto("/settings");
}

test.describe("RUN 14 / settings save after a failed load", () => {
  test("control: a successful load posts the stored custom value", async ({ page }) => {
    let posted = null;
    await mountSettings(page, {
      settingsBody: { brand: { prohibitedClaims: CUSTOM_CLAIM } },
      onPost: (body) => { posted = body; },
    });

    await expect(page.getByRole("heading", { name: /Settings/i })).toBeVisible();
    await expect(page.locator("textarea").first()).toHaveValue(CUSTOM_CLAIM);

    await page.getByRole("button", { name: /Save Changes/i }).click();
    await expect.poll(() => posted !== null, { timeout: 10_000 }).toBe(true);

    expect(posted.brand.prohibitedClaims).toBe(CUSTOM_CLAIM);
    expect(posted.platforms).toBeTruthy();
    expect(posted.cost).toBeTruthy();
  });

  test("a 500 on load still posts the hard-coded defaults", async ({ page }) => {
    let posted = null;
    await mountSettings(page, {
      settingsBody: undefined,
      settingsStatus: 500,
      onPost: (body) => { posted = body; },
    });

    await expect(page.getByTestId("settings-load-error")).toBeVisible();
    await expect(page.locator("textarea").first()).toHaveValue(DEFAULT_CLAIM);

    await page.getByRole("button", { name: /Save Changes/i }).click();
    await expect.poll(() => posted !== null, { timeout: 10_000 }).toBe(true);

    // The page loaded nothing, yet Save sends a complete rulebook made of defaults.
    // POST /api/settings spreads this over the stored rules, so every field it
    // contains replaces the saved value.
    expect(posted.brand.prohibitedClaims).toBe(DEFAULT_CLAIM);
    expect(posted.brand.mandatoryCta).toBeTruthy();
    expect(posted.platforms.hookWindowSec).toBeTruthy();
    expect(posted.cost.dailySpendCap).toBeTruthy();
  });
});

const HISTORY_ROW = {
  id: "720171ee-0000-4000-8000-000000000001",
  jobId: "720171ee-0000-4000-8000-000000000002",
  filename: "audit-history.mp4",
  createdAt: "2026-11-01T10:00:00.000Z",
  verdict: "READY",
  mustFixCount: 0,
  status: "completed",
};

async function mountAnalyzer(page, { historyFirst, historyMore }) {
  await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json(HEALTH)));
  await page.route(/\/api\/health(\?.*)?$/, (r) => r.fulfill(json(HEALTH)));
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (r) => r.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("cursor")) return historyMore(route);
    return historyFirst(route);
  });
  await page.goto("/analyzer");
}

test.describe("RUN 14 / history 401 handling", () => {
  test("control: a 401 on the first history page redirects to /login", async ({ page }) => {
    await mountAnalyzer(page, {
      historyFirst: (route) => route.fulfill(json({ error: "Authentication required" }, 401)),
      historyMore: (route) => route.fulfill(json({ error: "Authentication required" }, 401)),
    });

    await page.waitForURL(/\/login(\?|$)/, { timeout: 15_000 });
    expect(new URL(page.url()).searchParams.get("next")).toBe("/analyzer");
  });

  test("a 401 on Load older paints the raw auth text instead", async ({ page }) => {
    await mountAnalyzer(page, {
      historyFirst: (route) => route.fulfill(json({ jobs: [HISTORY_ROW], nextCursor: "2026-11-01T10:00:00.000Z_720171ee-0000-4000-8000-000000000001" })),
      historyMore: (route) => route.fulfill(json({ error: "Authentication required" }, 401)),
    });

    await expect(page.getByText("audit-history.mp4")).toBeVisible();
    await page.getByRole("button", { name: /Load older/i }).click();

    // loadMoreHistory() has no handleUnauthorized call, so the error is rendered.
    await expect(page.getByText("Authentication required")).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/analyzer");
  });
});
