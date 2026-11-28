import { test, expect } from "@playwright/test";

import { installApiMocks } from "./support/mockApi.mjs";
import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * CHECKPOINT 11C 1.9: prove Product Intel's primary button, tabs and chips use
 * the SAME computed style as their Competitor Intel counterparts.
 *
 * The reference values are read from the live Competitor Intel page at the same
 * viewport, not hard-coded, so a change to the reference page would show up here
 * rather than being silently ignored.
 */
const PROPS = [
  "height",
  "paddingTop",
  "paddingRight",
  "paddingLeft",
  "borderTopLeftRadius",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "backgroundImage",
  "backgroundColor",
  "borderTopColor",
];

async function computed(locator, props = PROPS) {
  return locator.evaluate((node, names) => {
    const style = getComputedStyle(node);
    const out = {};
    for (const name of names) out[name] = style[name];
    return out;
  }, props);
}

/** Supabase REST calls and the competitor API are mocked by installCompetitorMocks. */

test.describe("design parity with Competitor Intel", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("the primary scan button matches Scan Trends Now", async ({ page }) => {
    await installApiMocks(page);

    await page.goto("/competitors");
    const reference = page.getByTestId("scan-trends-now");
    await expect(reference).toBeVisible({ timeout: 20000 });
    const expected = await computed(reference);

    // Install the Product Intel mocks after reading the reference style.
    await installProductIntelMocks(page);
    await page.goto("/product-intel?tab=prices");
    const actual = await computed(page.getByTestId("product-scan-open"));

    // Gradient, radius, sizing and weight must match the reference exactly.
    expect(actual.backgroundImage).toBe(expected.backgroundImage);
    expect(actual.borderTopLeftRadius).toBe(expected.borderTopLeftRadius);
    expect(actual.fontSize).toBe(expected.fontSize);
    expect(actual.fontWeight).toBe(expected.fontWeight);
    expect(actual.paddingTop).toBe(expected.paddingTop);
    expect(actual.paddingLeft).toBe(expected.paddingLeft);
    expect(actual.height).toBe(expected.height);

    // The FONT is deliberately different, and better: the reference button
    // renders in Arial because globals.css sets the app font on `body` and native
    // <button> does not inherit it. Product Intel's own rule fixes that inside
    // .pi-shell, which the owner asked for, so the button uses the app font
    // instead of Arial. This is the one property that must NOT match.
    expect(actual.fontFamily).toContain("Plus Jakarta Sans");
    expect(actual.fontFamily).not.toBe(expected.fontFamily);
  });

  test("the four Product Intel tabs match the Competitor Intel tab treatment", async ({ page }) => {
    await installApiMocks(page);

    await page.goto("/competitors");
    await expect(page.getByTestId("organic-count")).toBeVisible({ timeout: 20000 });
    const reference = await computed(
      page.getByRole("button", { name: /Organic Feed & Trends/ }),
    );

    // Install the Product Intel mocks only after the reference values are read,
    // so the two mock sets cannot shadow each other.
    await installProductIntelMocks(page);
    await page.goto("/product-intel?tab=prices");
    const tab = page.getByRole("tab", { name: /Price Comparison/ });
    await expect(tab).toBeVisible();
    const actual = await computed(tab);

    expect(actual.backgroundImage).toBe(reference.backgroundImage);
    expect(actual.fontSize).toBe(reference.fontSize);
    expect(actual.fontWeight).toBe(reference.fontWeight);
    expect(actual.paddingTop).toBe(reference.paddingTop);
    expect(actual.paddingLeft).toBe(reference.paddingLeft);
    expect(actual.borderTopLeftRadius).toBe(reference.borderTopLeftRadius);

    // Font: the reference tab renders in Arial (native <button> does not inherit
    // the app font); Product Intel's .pi-shell rule corrects that, as instructed.
    expect(actual.fontFamily).toContain("Plus Jakarta Sans");

    // The active tab uses the reference's translucent fill, not a solid colour.
    expect(actual.backgroundColor).toBe(reference.backgroundColor);
  });

  test("exactly four tabs exist and the removed ones are unreachable", async ({ page }) => {
    await installProductIntelMocks(page);
    await page.goto("/product-intel?tab=prices");
    const tabs = page.getByRole("tab");
    await expect(tabs).toHaveCount(4);
    const names = await tabs.allInnerTexts();
    const joined = names.join(" | ");
    expect(joined).toContain("Price Comparison");
    expect(joined).toContain("Brand Presence");
    expect(joined).toContain("Price Changes");
    expect(joined).toContain("Review Queue");
    expect(joined.toLowerCase()).not.toContain("overview");
    expect(joined.toLowerCase()).not.toContain("stores & scans");

    // Old bookmarks land on Price Comparison instead of failing.
    await page.goto("/product-intel?tab=overview");
    await expect(page.getByTestId("prices-tab")).toBeVisible();
    await page.goto("/product-intel?tab=stores");
    await expect(page.getByTestId("prices-tab")).toBeVisible();
  });

  test("Product Intel buttons use the system font and are never underlined", async ({ page }) => {
    await installProductIntelMocks(page);
    await page.goto("/product-intel?tab=prices");
    const offenders = await page.evaluate(() => {
      const shell = document.querySelector(".pi-shell");
      if (!shell) return ["no .pi-shell"];
      const bad = [];
      for (const node of shell.querySelectorAll("button, a, [role=button]")) {
        const style = getComputedStyle(node);
        if (style.textDecorationLine.includes("underline")) {
          bad.push(`underline: ${node.textContent?.slice(0, 30)}`);
        }
        const family = style.fontFamily || "";
        if (!/Jakarta|system-ui|-apple-system|sans-serif/i.test(family)) {
          bad.push(`font: ${node.textContent?.slice(0, 30)} -> ${family}`);
        }
      }
      return bad.slice(0, 10);
    });
    expect(offenders).toEqual([]);
  });
});
