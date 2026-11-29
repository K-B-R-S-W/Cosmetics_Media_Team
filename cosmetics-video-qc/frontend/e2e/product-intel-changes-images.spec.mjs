import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * CHECKPOINT 16 (follow-up) — Price Changes thumbnails.
 *
 * `buildChanges` now copies `offer.image_url` onto each row, so <ProductThumb
 * url={row.image_url}> has something to render. This proves, on the rendered page at
 * two widths, that:
 *   * a row whose event has an image SHOWS that image,
 *   * a row with no image shows the INITIALS placeholder,
 *   * no broken-image icon appears anywhere,
 *   * there is no horizontal scroll.
 */

const OUT = path.resolve("..", "docs", "product-intel", "screenshots");
fs.mkdirSync(OUT, { recursive: true });

for (const viewport of [
  { name: "1440", width: 1440, height: 900 },
  { name: "390", width: 390, height: 844 },
]) {
  test(`Price Changes shows thumbnails at ${viewport.name}px`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await installProductIntelMocks(page);
    await page.goto("/product-intel?tab=changes");
    await expect(page.getByTestId("changes-tab")).toBeVisible();
    // Let any failing image settle so ProductThumb can swap to its placeholder.
    await page.waitForTimeout(1200);

    // Get the rows into view: at 390px the sidebar sits above the page, and the
    // desktop table is hidden by CSS while the cards are shown. `or()` would match the
    // hidden table first, so the VISIBLE container is chosen by width.
    const container =
      viewport.width <= 900 ? page.getByTestId("changes-cards") : page.getByTestId("changes-table");
    await container.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(OUT, `${viewport.name}-pi16-changes.png`) });

    const audit = await page.evaluate(() => {
      const visible = (node) => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && node.offsetParent !== null;
      };
      const cells = Array.from(document.querySelectorAll(".pi-product-cell")).filter(visible);
      const images = cells.map((cell) => cell.querySelector("img")).filter(Boolean);
      return {
        cells: cells.length,
        images: images.length,
        broken: images.filter((img) => img.complete && img.naturalWidth === 0).length,
        initials: cells.filter((cell) => !cell.querySelector("img") && cell.textContent.trim())
          .length,
        missingAlt: images.filter((img) => !img.getAttribute("alt")).length,
        missingSize: images.filter(
          (img) => !img.getAttribute("width") || !img.getAttribute("height"),
        ).length,
        // A "photo" row must show an image; the one without must show text.
        rowsNamed: cells.map((cell) => cell.textContent.split("\n")[0].trim().slice(0, 28)),
        bodyOverflow: document.documentElement.scrollWidth > window.innerWidth + 2,
      };
    });

    // The fixture gives exactly one change an image and leaves the other without.
    expect(audit.cells, "rows must render").toBeGreaterThan(0);
    expect(audit.images, "the row with an image must render one").toBeGreaterThan(0);
    expect(audit.initials, "the row without an image must show initials").toBeGreaterThan(0);
    expect(audit.broken, "no broken-image icon").toBe(0);
    expect(audit.missingAlt).toBe(0);
    expect(audit.missingSize).toBe(0);
    expect(audit.bodyOverflow, "no horizontal scroll").toBe(false);
  });
}
