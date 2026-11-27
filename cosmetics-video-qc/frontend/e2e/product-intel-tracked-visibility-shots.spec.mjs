import { expect, test } from "@playwright/test";
import path from "node:path";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * CHECKPOINT 10 C: screenshots of the tracked-mode notes.
 */

const OUT = path.resolve("..", "docs", "product-intel", "screenshots");

async function capture(page, name) {
  await page.addStyleTag({
    content: "nextjs-portal,[data-nextjs-toast],[data-next-badge-root],#__next-build-watcher,#next-logo{display:none !important}",
  }).catch(() => {});
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
}

test.beforeEach(async ({ page }) => {
  await installProductIntelMocks(page);
});

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`tracked notes at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });

    await page.goto("/product-intel?tab=stores");
    await expect(page.getByTestId("stores-tab")).toBeVisible();
    await page.waitForTimeout(700);
    await capture(page, `${width}-stores-tracked`);

    await page.goto("/product-intel?tab=changes");
    await expect(page.getByTestId("changes-tracked-note")).toBeVisible();
    await page.waitForTimeout(500);
    await capture(page, `${width}-changes-tracked`);
  });
}
