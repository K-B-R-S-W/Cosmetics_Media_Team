/**
 * Trends must look like Competitor Intel without sharing its code.
 *
 * The Trends tab bar and tokens are a copy of the Competitor Intel treatment
 * (padding 10px 20px, radius 10, 13px / 700, transparent -> rgba(255,255,255,0.08)
 * + var(--border-subtle)). This test reads the computed style from the live DOM of
 * both pages and fails if they drift, so "it looks similar" is a measurement, not
 * an opinion.
 *
 * Offline: same fake identity provider and mocked APIs as the other specs.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const PROPS = [
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "borderTopLeftRadius",
  "borderTopRightRadius",
  "fontSize",
  "fontWeight",
  "lineHeight",
  "fontFamily",
  "whiteSpace",
  "cursor",
];

const backgroundOf = (locator) => locator.evaluate(
  (element) => window.getComputedStyle(element).backgroundColor,
);
const borderOf = (locator) => locator.evaluate(
  (element) => window.getComputedStyle(element).borderColor,
);

async function stylesOf(locator) {
  return locator.evaluate((element, props) => {
    const style = window.getComputedStyle(element);
    return Object.fromEntries(props.map((prop) => [prop, style[prop]]));
  }, PROPS);
}

test("the Trends tab matches the Competitor Intel tab", async ({ page }) => {
  await installApiMocks(page);

  await page.route(/\/api\/trends\/items(\?.*)?$/, (route) => route.fulfill(
    json({ items: [], workerEnabled: true }),
  ));
  await page.route(/\/api\/trends\/scans\/estimate(\?.*)?$/, (route) => route.fulfill(
    json({ seedCount: 8, resultsPerSeed: 15, resultsCap: 120, estimatedCostUsd: 0.72 }),
  ));

  // Competitor Intel tab, active and inactive.
  await page.goto("/competitors");
  const competitorActiveTab = page.locator("button", { hasText: "Organic Feed & Trends" }).first();
  const competitorInactiveTab = page.locator("button", { hasText: "Ad Intelligence & Creative Library" }).first();
  await expect(competitorActiveTab).toBeVisible();
  await expect(competitorInactiveTab).toBeVisible();
  const competitorActive = await stylesOf(competitorActiveTab);
  const competitorInactive = await stylesOf(competitorInactiveTab);
  // Colours must be read before leaving this page.
  const competitorBgActive = await backgroundOf(competitorActiveTab);
  const competitorBgInactive = await backgroundOf(competitorInactiveTab);
  const competitorBorderActive = await borderOf(competitorActiveTab);

  // Trends tab, active and inactive.
  await page.goto("/trends");
  const latestTab = page.getByRole("tab", { name: /Latest Trends/ });
  await expect(latestTab).toBeVisible();
  const trendsActive = await stylesOf(latestTab);
  const trendsInactive = await stylesOf(page.getByRole("tab", { name: /Shortlist/ }));

  // Geometry and type must be identical, property by property.
  for (const prop of PROPS) {
    expect(trendsActive[prop], `active ${prop}`).toBe(competitorActive[prop]);
    expect(trendsInactive[prop], `inactive ${prop}`).toBe(competitorInactive[prop]);
  }

  // Colour treatment: active is the same translucent white, inactive transparent.
  expect(await backgroundOf(latestTab)).toBe(competitorBgActive);
  expect(await backgroundOf(page.getByRole("tab", { name: /Shortlist/ })))
    .toBe(competitorBgInactive);

  // The border colours come from the same tokens.
  expect(await borderOf(latestTab)).toBe(competitorBorderActive);
});

test("Trends cards use the app radius, border and panel tokens", async ({ page }) => {
  await installApiMocks(page);
  await page.route(/\/api\/trends\/items(\?.*)?$/, (route) => route.fulfill(json({
    workerEnabled: true,
    items: [{
      video_id: "7700000000000000001",
      link: "https://www.tiktok.com/@c/video/7700000000000000001",
      creator_name: "beauty by sam",
      creator_followers: 100,
      views: 50_000,
      likes: 10,
      comments: 1,
      shares: 10,
      saves: 1,
      length_sec: 10,
      posted_at: new Date().toISOString(),
      caption: "caption",
      language: "en",
      country: "US",
      is_ad: false,
      cover_url: null,
      found_by: ["beauty advisor skit"],
      outlier: 10,
      share_rate: 0.01,
      status: "new",
      video_status: "none",
    }],
  })));
  await page.route(/\/api\/trends\/scans\/estimate(\?.*)?$/, (route) => route.fulfill(
    json({ seedCount: 8 }),
  ));

  await page.goto("/trends");
  const card = page.locator(".tr-card").first();
  await expect(card).toBeVisible();
  const values = await card.evaluate((element) => {
    const style = window.getComputedStyle(element);
    return {
      radius: style.borderTopLeftRadius,
      borderWidth: style.borderTopWidth,
      borderStyle: style.borderTopStyle,
      fontFamily: style.fontFamily,
    };
  });
  expect(values.radius).toBe("12px");
  expect(values.borderWidth).toBe("1px");
  expect(values.borderStyle).toBe("solid");
  // The system font stack, never a web font.
  expect(values.fontFamily.toLowerCase()).not.toMatch(/roboto|inter|helvetica neue/);
});
