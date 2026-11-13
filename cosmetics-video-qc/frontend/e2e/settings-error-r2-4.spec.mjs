/**
 * R2-4 — a failed API call shows the generic message plus the request id, never
 * the server's internal error text.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const WIDTHS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];

test("R2-4 the settings toast keeps the generic error and request id", async ({ page }) => {
  // Nothing in this spec may reach the real API/Supabase.
  await page.route("**/api/**", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: "{}",
  }));
  await installApiMocks(page);
  await page.route("**/api/settings/competitors", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ competitors: [] }),
  }));
  await page.route("**/api/settings", (route) => {
    if (route.request().method() === "POST") {
      return route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({
          error: "Internal server error",
          requestId: "req-r2-4-123",
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        brand: { prohibitedClaims: "", mandatoryCta: "", transformationDisclaimer: "" },
        platforms: { hookWindowSec: 3, minSceneChanges: 2, targetLufs: "-14.0 LUFS", voiceMusicHeadroom: "+5.0 dB" },
        cost: { dailySpendCap: 5, monthlyBudgetCeiling: 50, primaryVisionModel: "gemini-3.1-pro-preview" },
        modelRouting: {},
      }),
    });
  });

  await page.goto("/settings");
  const save = page.getByRole("button", { name: /Save Changes/i });
  await expect(save).toBeVisible();
  await save.click();

  const error = page.getByTestId("settings-save-error");
  await expect(error).toBeVisible();
  await expect(error).toContainText("Internal server error");
  await expect(error).toContainText("request req-r2-4-123");
  await expect(error).not.toContainText(/SQL|stack|constraint|relation/i);

  for (const viewport of WIDTHS) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(100);
    await page.screenshot({
      path: `test-results/screens/r2/settings-error-${viewport.width}.png`,
      animations: "disabled",
    });
  }
});
