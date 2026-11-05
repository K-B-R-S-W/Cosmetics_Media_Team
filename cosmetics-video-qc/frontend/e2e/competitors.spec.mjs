/**
 * P4.2 STEP 0 — smoke: the real page loads behind the real auth flow with mocked APIs.
 *
 * Screenshots of every state touched are written to test-results/screens/<step>/ and
 * listed in the final report.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { shot } from "./support/shots.mjs";

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 1024, height: 768 },
  { name: "mobile", width: 390, height: 844 },
];

test.describe("competitors page loads", () => {
  for (const viewport of VIEWPORTS) {
    test(`organic tab renders at ${viewport.name}`, async ({ page }) => {
      const errors = watchErrors(page);
      await installApiMocks(page);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto("/competitors");
      await expect(page.getByRole("heading", { name: /Competitor Intelligence/i })).toBeVisible();
      await expect(page.getByText("New turmeric glow serum for the festive season")).toBeVisible();
      await shot(page, "step0", `organic-${viewport.name}`);
      await assertNoErrors(errors);
    });
  }
});
