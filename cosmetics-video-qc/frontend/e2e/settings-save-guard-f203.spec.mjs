/**
 * RUN 15 / F2-03: a failed Settings load must not be saveable.
 *
 * The page kept DEFAULT_SETTINGS when /api/settings failed and the banner said
 * "saving still works". Save posted that whole object and POST /api/settings spreads
 * each section over the stored rules, so one click after a failed load replaced the
 * real brand rules with the hard-coded defaults.
 *
 * Now a HARD FAIL (non-OK response, unparseable body, or no body) disables Save and
 * offers Retry. The PARTIAL-SHAPE case is deliberately unchanged: defaults fill the
 * missing fields and saving is allowed, because the operator can see the banner and
 * every field they are about to write.
 *
 * Promoted from e2e/audit/evidence.audit.spec.mjs into the normal suite.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const HEALTH = { status: "ok", worker: "online", heartbeatFreshness: "fresh" };
const CUSTOM_CLAIM = "AUDIT CUSTOM CLAIM: no prescription needed";

async function mountSettings(page, { getSettings, onPost }) {
  await installApiMocks(page);
  await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json(HEALTH)));
  await page.route(/\/api\/settings\/keys(\?.*)?$/, (r) => r.fulfill(json({ keys: {}, configured: {} })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (r) => r.fulfill(json({ state: "off" })));
  await page.route(/\/api\/settings\/costs(\?.*)?$/, (r) => r.fulfill(json({ today: 0, month: 0, budget: 5, blocked: false, videos: [] })));
  await page.route(/\/api\/settings\/competitors(\?.*)?$/, (r) => r.fulfill(json({ competitors: [], ownBrands: [] })));
  await page.route(/\/api\/settings(\?.*)?$/, async (route) => {
    if (route.request().method() === "POST") {
      if (onPost) onPost(route.request().postDataJSON());
      return route.fulfill(json({ success: true }));
    }
    return getSettings(route);
  });
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: /Settings/i })).toBeVisible();
}

const saveButton = (page) => page.getByRole("button", { name: /Save Changes/i });

test.describe("RUN 15 / F2-03 a failed load is not saveable", () => {
  test("a 500 on load disables Save and offers Retry", async ({ page }) => {
    let posts = 0;
    await mountSettings(page, {
      getSettings: (r) => r.fulfill(json({ error: "Internal server error", requestId: "audit" }, 500)),
      onPost: () => { posts += 1; },
    });

    await expect(page.getByTestId("settings-load-error")).toBeVisible();
    await expect(saveButton(page)).toBeDisabled();
    await expect(page.getByTestId("settings-load-error")).not.toContainText(/saving still works/i);

    // A disabled button must not post, even if something clicks it.
    await saveButton(page).click({ force: true }).catch(() => {});
    await page.waitForTimeout(500);
    expect(posts).toBe(0);
  });

  test("Retry re-runs the load and recovers to a saveable page", async ({ page }) => {
    // A stateful switch, not a call counter: `next dev` with reactStrictMode runs the
    // mount effect twice, so "the second request succeeds" fires before any click.
    const gate = { fail: true };
    await mountSettings(page, {
      getSettings: (r) => (gate.fail
        ? r.fulfill(json({ error: "Internal server error" }, 500))
        : r.fulfill(json({ brand: { prohibitedClaims: CUSTOM_CLAIM } }))),
    });

    const banner = page.getByTestId("settings-load-error");
    await expect(banner).toBeVisible();
    await expect(banner.getByRole("button", { name: /Retry/i })).toBeVisible();

    gate.fail = false;
    await banner.getByRole("button", { name: /Retry/i }).click();

    await expect(banner).toHaveCount(0, { timeout: 10_000 });
    await expect(page.locator("textarea").first()).toHaveValue(CUSTOM_CLAIM);
    await expect(saveButton(page)).toBeEnabled();
  });

  test("control: a successful load posts the stored custom value", async ({ page }) => {
    let posted = null;
    await mountSettings(page, {
      getSettings: (r) => r.fulfill(json({ brand: { prohibitedClaims: CUSTOM_CLAIM } })),
      onPost: (body) => { posted = body; },
    });

    await expect(page.locator("textarea").first()).toHaveValue(CUSTOM_CLAIM);
    await expect(saveButton(page)).toBeEnabled();
    await saveButton(page).click();

    await expect.poll(() => posted !== null, { timeout: 10_000 }).toBe(true);
    expect(posted.brand.prohibitedClaims).toBe(CUSTOM_CLAIM);
  });

  test("control: a partial shape still saves (defaults fill the gaps)", async ({ page }) => {
    let posted = null;
    await mountSettings(page, {
      // A *wrong-typed* section is what produces `shapeProblems`; a merely absent
      // field is legitimate and silent (mergeSettings fills it from the defaults).
      getSettings: (r) => r.fulfill(json({ brand: "oops" })),
      onPost: (body) => { posted = body; },
    });

    // The banner explains the filled fields, and Save stays available on purpose:
    // the operator can see which fields were defaulted.
    await expect(page.getByTestId("settings-load-error")).toBeVisible();
    await expect(page.getByTestId("settings-load-error")).toContainText(/wrong shape/i);
    await expect(saveButton(page)).toBeEnabled();
    await saveButton(page).click();

    await expect.poll(() => posted !== null, { timeout: 10_000 }).toBe(true);
    expect(posted.brand.prohibitedClaims).toBeTruthy();
  });
});
