/**
 * C1 — the "All" page size must not fail the feed, and the label must be honest.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";
import { shotAtAllViewports } from "./support/shots.mjs";

test("C1 the maximum page size renders cards without the Bad Request banner", async ({ page }) => {
  await installApiMocks(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/competitors");

  await expect(page.getByRole("heading", { name: /Competitor Intelligence/i })).toBeVisible();
  const select = page.getByTestId("feed-page-size");
  await expect(select).toBeVisible();
  await select.selectOption("all");

  await expect(select.locator("option:checked")).toHaveText("1000 (max)");
  await expect(page.getByText("New turmeric glow serum for the festive season")).toBeVisible();
  await expect(page.getByText(/Failed to query competitor posts/i)).toHaveCount(0);
  await expect(page.getByText(/Bad Request/i)).toHaveCount(0);
  await expect(page.getByText(/Live refresh has failed three times/i)).toHaveCount(0);
  await expect(page.getByTestId("feed-range")).toContainText("Showing 1-");

  await shotAtAllViewports(page, "c1", "page-size-max", async (viewport) => {
    await expect(page.getByText("New turmeric glow serum for the festive season"),
      `card at ${viewport.name}`).toBeVisible();
    await expect(page.getByText(/Failed to query competitor posts/i),
      `no feed error at ${viewport.name}`).toHaveCount(0);
  });
});
