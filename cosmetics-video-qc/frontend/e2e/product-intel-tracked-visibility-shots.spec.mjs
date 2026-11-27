import { expect, test } from "@playwright/test";
import path from "node:path";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * CHECKPOINT 11 section C and E.2: screenshots of the tracked-mode notes and the
 * Scan popup that now carries them.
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
  test(`tracked notes and Scan popup at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });

    await page.goto("/product-intel?tab=prices");
    await page.getByTestId("product-scan-open").click();
    await expect(page.getByTestId("product-scan-dialog")).toBeVisible();
    await page.waitForTimeout(700);
    await capture(page, `${width}-scan-popup`);

    await page.goto("/product-intel?tab=changes");
    await expect(page.getByTestId("changes-tracked-note")).toBeVisible();
    await page.waitForTimeout(500);
    await capture(page, `${width}-changes-tracked`);
  });
}
