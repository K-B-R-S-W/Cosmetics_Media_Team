/**
 * P4.2 STEP 0 — network fixtures for the browser.
 *
 * Every /api/** call the competitor pages make is answered here, so the suite needs no
 * live Supabase data, no Apify run and no backend process. The image URLs used by the
 * fixtures are served from /e2e-assets/* (one of them answers 404 on purpose, to model
 * an expired Meta CDN link).
 */
import { ADS_RESPONSE, CHECK_RESPONSE, HEALTH_RESPONSE, POSTS_RESPONSE } from "./fixtures.mjs";

// A 8x8 dark PNG, so an <img> actually decodes and has real dimensions.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAHElEQVQoz2NkYPjPwMDAwMDAxMDAwMDAAAAaAAH/"
  + "0w1eAAAAAElFTkSuQmCC",
  "base64",
);

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

export async function installApiMocks(page, overrides = {}) {
  const ads = overrides.ads || ADS_RESPONSE;
  const check = overrides.check || CHECK_RESPONSE;
  const posts = overrides.posts || POSTS_RESPONSE;
  const reports = overrides.reports || { reports: [] };
  const report = overrides.report || null;

  // Images first: the most specific patterns must win, and Playwright tries the
  // handlers in reverse registration order.
  await page.route("**/e2e-assets/expired-404.png", (route) => route.fulfill({ status: 404, body: "" }));
  await page.route("**/e2e-assets/**", (route) => route.fulfill({
    status: 200,
    contentType: "image/png",
    body: PNG,
  }));

  await page.route(/\/api\/competitors\/check\/[^/?]+/, (route) => route.fulfill(json({
    run: { id: "run-1", status: "completed", cost_usd: 0.044161, per_competitor_results: [] },
    reportId: null,
  })));
  await page.route(/\/api\/competitors\/reports(\?.*)?$/, (route) => route.fulfill(json(reports)));
  await page.route(/\/api\/competitors\/reports\/[^/?]+$/, (route) => route.fulfill(
    report ? json(report) : json({ error: "Report not found" }, 404),
  ));
  await page.route(/\/api\/competitors\/ads(\?.*)?$/, (route) => route.fulfill(json(ads)));
  await page.route(/\/api\/competitors\/check(\?.*)?$/, (route) => route.fulfill(json(check)));
  await page.route(/\/api\/competitors(\?.*)?$/, (route) => route.fulfill(json(posts)));
  await page.route(/\/api\/health(\?.*)?$/, (route) => route.fulfill(json(HEALTH_RESPONSE)));
  await page.route(/\/api\/settings(\?.*)?$/, (route) => route.fulfill(json({ competitors: [], keys: {} })));
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json({ recent: [], stats: {} })));
  await page.route(/\/api\/prediction(\?.*)?$/, (route) => route.fulfill(json({})));
}

/**
 * Collect console errors and uncaught page errors so every test can assert none
 * happened (P4.2 STEP 5).
 */
export function watchErrors(page) {
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  return errors;
}

export async function assertNoErrors(errors, label = "the page") {
  if (errors.length) {
    throw new Error(`${label} reported ${errors.length} error(s):\n${errors.join("\n")}`);
  }
}
