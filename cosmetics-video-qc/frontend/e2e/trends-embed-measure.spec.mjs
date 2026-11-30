/**
 * Measure the REAL TikTok embed (opt-in, needs internet).
 *
 * The white area around the video is painted by TikTok's own embed document
 * inside a cross-origin iframe, so no CSS of ours can be inspected from the
 * page. This spec therefore measures by PIXELS: it screenshots the iframe area,
 * decodes that screenshot in a scratch canvas, and reports
 *
 *   - the iframe's rendered size,
 *   - the bounding box of every non-near-white pixel (the video),
 *   - the white margin on each side, in CSS pixels.
 *
 * It is deliberately read-only and touches nothing but tiktok.com.
 *
 *   $env:TRENDS_EMBED_REAL="1"
 *   $env:TRENDS_EMBED_VIDEO_ID="<a real video id from trend_items>"
 *   npx playwright test e2e/trends-embed-measure.spec.mjs --config playwright.real.config.mjs
 *
 * Results are written to docs/trends/real-data/embed-measure.json and one
 * screenshot per width lands next to it.
 */
import fs from "node:fs/promises";
import path from "node:path";

import { test, expect } from "@playwright/test";

const REAL = process.env.TRENDS_EMBED_REAL === "1";
const VIDEO_ID = process.env.TRENDS_EMBED_VIDEO_ID || "7710269667759181070";
const OUT = path.resolve("..", "docs", "trends", "real-data");
const WIDTHS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "820", width: 820, height: 1000 },
  { name: "390", width: 390, height: 844 },
];

/** Anything this close to white counts as "the white the owner reported". */
const NEAR_WHITE = 245;

/**
 * Decode a PNG screenshot and return the bounding box of non-near-white pixels.
 *
 * Done in a blank page's canvas: no image library, no new dependency, and the
 * screenshot is measured exactly as it was captured.
 */
async function measure(buffer) {
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const dataUrl = `data:image/png;base64,${buffer.toString("base64")}`;
    return await page.evaluate(async ({ src, nearWhite }) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(image, 0, 0);
      const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);

      let minX = width;
      let minY = height;
      let maxX = -1;
      let maxY = -1;
      let whitePixels = 0;
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const offset = (y * width + x) * 4;
          const r = data[offset];
          const g = data[offset + 1];
          const b = data[offset + 2];
          const a = data[offset + 3];
          if (a < 8) continue;
          if (r >= nearWhite && g >= nearWhite && b >= nearWhite) {
            whitePixels += 1;
            continue;
          }
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }

      const found = maxX >= 0 && maxY >= 0;
      return {
        image: { width, height },
        content: found
          ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
          : null,
        margins: found
          ? { top: minY, right: width - 1 - maxX, bottom: height - 1 - maxY, left: minX }
          : null,
        whitePixels,
        whitePct: Math.round((whitePixels / (width * height)) * 1000) / 10,
      };
    }, { src: dataUrl, nearWhite: NEAR_WHITE });
  } finally {
    await browser.close();
  }
}

test.describe("Real TikTok embed measurement", () => {
  // This spec never touches the app, so it needs no signed-in session: the shared
  // real config supplies one for the other real-data specs, and overriding it here
  // means the measurement can run on a machine that has never signed in.
  test.use({ storageState: { cookies: [], origins: [] } });

  test.skip(!REAL, "set TRENDS_EMBED_REAL=1 to measure the real embed (needs internet)");

  /**
   * The variants decide fix (i) vs fix (ii) with evidence, not a guess:
   *
   *   default           – what the dialog does today;
   *   color-scheme      – the iframe carries `color-scheme: dark`. If the white is
   *                       the iframe's own canvas backdrop, this removes it;
   *   prefers-dark      – the browser emulates `prefers-color-scheme: dark`, which
   *                       is what a dark-aware embed document would react to;
   *   both              – both hints together.
   *
   * If none of them reduces the white, the white is painted by TikTok's document and
   * only clipping (fix ii) can remove it.
   */
  const VARIANTS = [
    { name: "default", css: "", dark: false },
    { name: "color-scheme", css: "color-scheme: dark;", dark: false },
    { name: "prefers-dark", css: "", dark: true },
    { name: "both", css: "color-scheme: dark;", dark: true },
  ];

  test("measure the video rect and the white margins at 1440 / 820 / 390", async ({ browser }) => {
    test.setTimeout(300_000);
    await fs.mkdir(OUT, { recursive: true });
    const report = { videoId: VIDEO_ID, nearWhiteThreshold: NEAR_WHITE, widths: [] };

    for (const viewport of WIDTHS) {
      for (const variant of VARIANTS) {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme: variant.dark ? "dark" : "light",
        });
        const page = await context.newPage();
        try {
          await page.setContent(`<!doctype html>
            <style>
              html, body { margin: 0; background: #000; }
              #frame { width: 360px; height: 640px; border: 0; display: block; background: #000; ${variant.css} }
            </style>
            <iframe id="frame" src="https://www.tiktok.com/embed/v2/${VIDEO_ID}"
              allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe>`);

          // Give TikTok's player time to paint the poster and its controls.
          await page.waitForTimeout(8000);

          const iframe = page.locator("#frame");
          const box = await iframe.boundingBox();
          const shot = await iframe.screenshot();
          const pixel = await measure(shot);
          const suffix = variant.name === "default" ? "" : `-${variant.name}`;
          await fs.writeFile(path.join(OUT, `embed-measure-${viewport.name}${suffix}.png`), shot);

          report.widths.push({
            viewport: viewport.name,
            variant: variant.name,
            iframeBox: box && { width: Math.round(box.width), height: Math.round(box.height) },
            ...pixel,
          });
        } finally {
          await context.close();
        }
      }
    }

    await fs.writeFile(
      path.join(OUT, "embed-measure.json"),
      `${JSON.stringify(report, null, 2)}\n`,
    );
    // The report is the deliverable; a non-null content box is the signal that the
    // embed actually rendered and the measurement is meaningful.
    for (const entry of report.widths) {
      expect(entry.content, `the embed painted something (${entry.variant} @ ${entry.viewport})`).not.toBeNull();
    }
  });
});
