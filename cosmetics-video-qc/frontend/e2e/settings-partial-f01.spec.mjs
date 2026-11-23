/**
 * RUN 11 / F-01: the Settings page must survive any /api/settings body.
 *
 * The page did `setSettingsData(sData)` wholesale and then read
 * `settingsData.brand.prohibitedClaims`, so a partial or wrong-shaped response threw
 * a TypeError and the whole route fell to the error boundary (a blank page).
 *
 * These tests drive the real page with a mocked API and assert it renders and stays
 * usable for: { brand: {} }, {}, a null-ish body, a malformed body and a 500.
 * All APIs are mocked; no Supabase or backend call is made.
 */
import { test, expect } from "@playwright/test";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const OK_KEYS = { keys: {}, configured: {} };
const OK_COSTS = { today: 0, month: 0, budget: 5, blocked: false, videos: [] };
const OK_COMPETITORS = { competitors: [], ownBrands: [] };

async function mount(page, settingsResponse) {
  await page.route(/\/api\/settings\/keys(\?.*)?$/, (r) => r.fulfill(json(OK_KEYS)));
  await page.route(/\/api\/settings\/costs(\?.*)?$/, (r) => r.fulfill(json(OK_COSTS)));
  await page.route(/\/api\/settings\/competitors(\?.*)?$/, (r) => r.fulfill(json(OK_COMPETITORS)));
  await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json({
    status: "ok", worker: "online", heartbeatFreshness: "fresh",
  })));
  await page.route(/\/api\/health(\?.*)?$/, (r) => r.fulfill(json({
    status: "ok", worker: "online", heartbeatFreshness: "fresh",
  })));
  await page.route(/\/api\/settings(\?.*)?$/, settingsResponse);
  await page.goto("/settings");
}

const CASES = [
  { name: "an empty brand object", body: { brand: {} } },
  { name: "a completely empty object", body: {} },
  { name: "a brand of null", body: { brand: null } },
  { name: "a brand of the wrong type", body: { brand: "oops" } },
  { name: "extra unknown sections", body: { brand: {}, surprise: { a: 1 } } },
];

test.describe("RUN 11 / F-01 settings survives a partial response", () => {
  for (const testCase of CASES) {
    test(`renders with ${testCase.name}`, async ({ page }) => {
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));

      await mount(page, (r) => r.fulfill(json(testCase.body)));

      // The page heading is the proof it rendered rather than hit the error boundary.
      await expect(page.getByRole("heading", { name: /Settings/i })).toBeVisible();
      await expect(page.getByText(/Brand Safety & Claim Rules/i)).toBeVisible();

      // The field must be usable and carry a real default, not "undefined".
      const claims = page.getByRole("textbox").filter({ hasText: "" }).first();
      expect(errors, errors.join("\n")).toEqual([]);
      await expect(page.locator("textarea").first()).not.toHaveValue("undefined");

      // Switching tabs must still work (no half-broken state left behind).
      await page.getByRole("button", { name: /Platform Threshold/i }).first().click();
      await expect(page.getByText(/Platform/i).first()).toBeVisible();
    });
  }

  test("renders a visible banner for a 500 without taking the page down", async ({ page }) => {
    await mount(page, (r) => r.fulfill(json({ error: "Internal server error", requestId: "audit" }, 500)));

    await expect(page.getByRole("heading", { name: /Settings/i })).toBeVisible();
    // The banner must be visible and must not leak internals.
    const banner = page.getByTestId("settings-load-error");
    await expect(banner).toBeVisible();
    await expect(banner).not.toContainText("Internal server error");
  });

  test("renders with a malformed (non-JSON) body", async ({ page }) => {
    await mount(page, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{not json" }));

    await expect(page.getByRole("heading", { name: /Settings/i })).toBeVisible();
    await expect(page.getByTestId("settings-load-error")).toBeVisible();
  });
});
