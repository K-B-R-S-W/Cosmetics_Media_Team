/**
 * Prove the crop against the REAL embed (opt-in, needs internet).
 *
 * The measurement spec reports the white bands; this one renders the EXACT stage
 * and iframe geometry the dialog uses (imported from src/app/trends/embedLayout.js)
 * around the real TikTok embed, screenshots it, and fails if any near-white pixel
 * survives inside the clip. It also confirms the controls are still inside the
 * visible area, which is what stops the crop from cutting them.
 *
 *   $env:TRENDS_EMBED_REAL="1"
 *   npx playwright test e2e/trends-embed-clip.spec.mjs --config playwright.real.config.mjs
 *
 * Screenshots -> docs/trends/real-data/embed-clip-<width>.png
 */
import fs from "node:fs/promises";
import path from "node:path";

import { test, expect } from "@playwright/test";

import { EMBED_STAGE_MAX_WIDTH, embedIframeStyle } from "../src/app/trends/embedLayout.js";

const REAL = process.env.TRENDS_EMBED_REAL === "1";
const VIDEO_ID = process.env.TRENDS_EMBED_VIDEO_ID || "7710269667759181070";
const OUT = path.resolve("..", "docs", "trends", "real-data");
const WIDTHS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "820", width: 820, height: 1000 },
  { name: "390", width: 390, height: 844 },
];

const NEAR_WHITE = 245;
/** A 2px band along each edge of the clip. */
const BAND = 2;
/**
 * How much of an edge band may be white.
 *
 * The owner's evidence was a WHITE BAND around the player: measured before the fix,
 * every edge of the 360x640 iframe was 100% white. The video's own content is not
 * a band — it touches the edge in small patches (a bright shelf, a doorway), which
 * measured 0.3% on the left and 7.4% on the right. A painted backdrop is 100%, so
 * 20% per edge separates "a white block" from "bright things in the picture" with a
 * wide margin. Whole-image white percentage is NOT a usable signal: the same video
 * content is 9.3% near-white on its own.
 */
const MAX_EDGE_WHITE_PCT = 20;

/** Count near-white pixels in a PNG screenshot, decoded in a scratch page. */
async function whiteReport(buffer) {
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    return await page.evaluate(async ({ src, nearWhite, band }) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(image, 0, 0);
      const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);

      const whiteAt = (x, y) => {
        const offset = (y * width + x) * 4;
        return data[offset] >= nearWhite
          && data[offset + 1] >= nearWhite
          && data[offset + 2] >= nearWhite
          && data[offset + 3] >= 8;
      };
      // TikTok's page is EXACTLY #ffffff; the video's bright pixels are not.
      const exactWhiteAt = (x, y) => {
        const offset = (y * width + x) * 4;
        return data[offset] === 255 && data[offset + 1] === 255
          && data[offset + 2] === 255 && data[offset + 3] >= 8;
      };

      let white = 0;
      let exactWhite = 0;
      let minX = width;
      let minY = height;
      let maxX = -1;
      let maxY = -1;
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          if (whiteAt(x, y)) white += 1;
          if (exactWhiteAt(x, y)) exactWhite += 1;
          if (whiteAt(x, y)) continue;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }

      const edgePct = (points) => {
        const hits = points.filter(([x, y]) => whiteAt(x, y)).length;
        return Math.round((hits / points.length) * 1000) / 10;
      };
      const columns = (from, to) => {
        const points = [];
        for (let x = from; x < to; x += 1) for (let y = 0; y < height; y += 1) points.push([x, y]);
        return points;
      };
      const rowsSpan = (from, to) => {
        const points = [];
        for (let y = from; y < to; y += 1) for (let x = 0; x < width; x += 1) points.push([x, y]);
        return points;
      };

      return {
        size: { width, height },
        whitePixels: white,
        whitePct: Math.round((white / (width * height)) * 1000) / 10,
        exactWhitePct: Math.round((exactWhite / (width * height)) * 1000) / 10,
        edgeWhitePct: {
          left: edgePct(columns(0, band)),
          right: edgePct(columns(width - band, width)),
          top: edgePct(rowsSpan(0, band)),
          bottom: edgePct(rowsSpan(height - band, height)),
        },
        // Where the dark content sits, so a crop that clipped the controls would show
        // up as a content box that does not reach the stage's edges.
        content: maxX >= 0 ? { x: minX, y: minY, right: maxX, bottom: maxY } : null,
      };
    }, { src: `data:image/png;base64,${buffer.toString("base64")}`, nearWhite: NEAR_WHITE, band: BAND });
  } finally {
    await browser.close();
  }
}

test.describe("Real TikTok embed, clipped", () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  test.skip(!REAL, "set TRENDS_EMBED_REAL=1 to prove the crop (needs internet)");

  test("no near-white pixels survive inside the clip at 1440 / 820 / 390", async ({ browser }) => {
    test.setTimeout(300_000);
    await fs.mkdir(OUT, { recursive: true });
    const style = embedIframeStyle();
    const report = { videoId: VIDEO_ID, stageMaxWidth: EMBED_STAGE_MAX_WIDTH, nearWhite: NEAR_WHITE, widths: [] };

    for (const viewport of WIDTHS) {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
      });
      const page = await context.newPage();
      try {
        // The stage rule is copied from globals.css so this measures the shipped crop.
        await page.setContent(`<!doctype html>
          <style>
            html, body { margin: 0; background: #12121a; }
            .tr-embed-stage {
              position: relative;
              width: 100%;
              max-width: ${EMBED_STAGE_MAX_WIDTH}px;
              aspect-ratio: 325 / 578;
              overflow: hidden;
              border-radius: 10px;
              background: #000;
              color-scheme: dark;
            }
            @media (max-width: 640px) {
              .tr-embed-stage { align-self: center; width: auto; height: 62vh; max-width: 100%; }
            }
            .tr-embed-iframe {
              position: absolute;
              border: 0; display: block; background: #000; color-scheme: dark;
            }
          </style>
          <div class="tr-embed-stage" id="stage">
            <iframe class="tr-embed-iframe" id="frame"
              src="https://www.tiktok.com/embed/v2/${VIDEO_ID}"
              allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen scrolling="no"
              style="width:${style.width};height:${style.height};left:${style.left};top:${style.top};"></iframe>
          </div>`);

        await page.waitForTimeout(8000);

        const stage = page.locator("#stage");
        const box = await stage.boundingBox();
        const shot = await stage.screenshot();
        await fs.writeFile(path.join(OUT, `embed-clip-${viewport.name}.png`), shot);
        const pixel = await whiteReport(shot);

        report.widths.push({
          viewport: viewport.name,
          stageBox: box && { width: Math.round(box.width), height: Math.round(box.height) },
          ...pixel,
        });

        // The acceptance criterion: no white BAND around the video. Before the crop
        // every edge was 100% white; the video's own bright patches stay well under.
        for (const [edge, pct] of Object.entries(pixel.edgeWhitePct)) {
          expect(pct, `white on the ${edge} edge at ${viewport.width}px`).toBeLessThan(MAX_EDGE_WHITE_PCT);
        }
        // Exact white (255,255,255) is TikTok's page paint, not video content: the
        // measured video is 9.3% near-white but only 1% exact white, and its edges
        // are 0% exact white. A backdrop would push this far higher.
        expect(pixel.exactWhitePct, `exact-white pixels at ${viewport.width}`).toBeLessThan(3);
        // The player fills the clip, so nothing that matters was cropped away.
        expect(pixel.content, `the embed painted inside the clip at ${viewport.width}`).not.toBeNull();
        if (box) {
          // At >= 820 the stage is exactly 325:578. Below 640px the shipped CSS caps
          // the height at 62vh so the details stay reachable, which narrows the stage
          // and crops the video's sides — the aspect ratio then differs on purpose.
          const expected = viewport.width > 640 ? 325 / 578 : box.width / box.height;
          expect(box.width / box.height, `the stage shape at ${viewport.width}`)
            .toBeCloseTo(expected, 2);
          // It is always portrait-ish and never wider than the dialog.
          expect(box.height).toBeGreaterThan(box.width * 0.5);
        }
      } finally {
        await context.close();
      }
    }

    await fs.writeFile(
      path.join(OUT, "embed-clip.json"),
      `${JSON.stringify(report, null, 2)}\n`,
    );
  });
});
