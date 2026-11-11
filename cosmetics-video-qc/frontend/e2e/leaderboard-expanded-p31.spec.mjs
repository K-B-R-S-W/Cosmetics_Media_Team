/** P31 — the expanded leaderboard panel: three blocks, no overlap, no page overflow. */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";
import { P15_DASHBOARD_RESPONSE } from "./support/fixtures.mjs";

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

async function openBoard(page) {
  await installApiMocks(page);
  await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (route) => route.fulfill(json({ windows: {}, postsWithHistory: 0 })));
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json(P15_DASHBOARD_RESPONSE)));
  await page.goto("/");
  await expect(page.getByTestId("leaderboard-row").first()).toBeVisible();
}

test("P31 the expanded stats are three separated blocks with no overlap", async ({ page }) => {
  await openBoard(page);
  await page.getByTestId("leaderboard-row").first().click();
  await expect(page.getByTestId("leaderboard-detail")).toBeVisible();
  for (const testid of ["leaderboard-block-reach", "leaderboard-block-engagement", "leaderboard-block-activity"]) {
    await expect(page.getByTestId(testid)).toBeVisible();
  }
  for (const viewport of [{ width: 1366, height: 900 }, { width: 1918, height: 1080 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(100);
    const boxes = await page.getByTestId("leaderboard-block-reach").evaluate((node) => {
      const panel = node.closest('[data-testid="leaderboard-detail"]');
      return [...panel.querySelectorAll("section")].map((section) => {
        const rect = section.getBoundingClientRect();
        return { id: section.getAttribute("data-testid"), top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
      });
    });
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i]; const b = boxes[j];
        const overlap = !(a.bottom <= b.top || b.bottom <= a.top || a.right <= b.left || b.right <= a.left);
        expect(overlap, `${a.id} overlaps ${b.id}`).toBe(false);
      }
    }
    const overflow = await page.getByTestId("leaderboard-detail").evaluate((node) => node.scrollWidth - node.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await page.getByTestId("leaderboard-detail").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/screens/p31/leaderboard-${viewport.width}x${viewport.height}.png`, animations: "disabled" });
  }
});
