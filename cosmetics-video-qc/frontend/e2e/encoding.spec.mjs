/**
 * P4.2 STEP 1 — encoding regression in the real browser.
 *
 * The page must never render the Latin-1 reading of UTF-8 text ("â€¢", "Â·", "â†’",
 * "â€¦") on any tab. The sequences are built from code points so this file stays clean.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors } from "./support/mockApi.mjs";
import { shotAtAllViewports } from "./support/shots.mjs";

const MOJIBAKE = [
  "\u00e2\u20ac", // "â€"
  "\u00c2\u00b7", // "Â·"
  "\u00e2\u2020", // "â†"
  "\u00c3",       // "Ã"
  "\u00ef\u00bf\u00bd", // "ï¿½"
];

async function expectCleanText(page, where) {
  const text = await page.locator("body").innerText();
  for (const sequence of MOJIBAKE) {
    expect(text.includes(sequence), `${where} rendered mojibake ${JSON.stringify(sequence)}`).toBe(false);
  }
}

/**
 * Console errors are collected here as EVIDENCE for later steps (the duplicate-name
 * React key warning and the 403 from an MP4 loaded as an image), not asserted yet: the
 * hard "no console.error" gate belongs to STEP 5, after steps 2 and 3 fix them.
 */
function logKnownErrors(errors, where) {
  if (errors.length) {
    console.log(`[${where}] console errors before the step 2/3 fixes:\n${errors.join("\n")}`);
  }
}

test.describe("no mojibake anywhere", () => {
  test("organic, ads, tiktok tabs and the check popup render clean text", async ({ page }) => {
    const errors = watchErrors(page);
    await installApiMocks(page);
    await page.goto("/competitors");
    await expect(page.getByText("New turmeric glow serum for the festive season")).toBeVisible();
    await expectCleanText(page, "the organic tab");

    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
    await expect(page.getByText(/ACTIVE CAMPAIGNS/i)).toBeVisible();
    // The top-CTAs tile joins labels with a real middle dot.
    await expectCleanText(page, "the ads tab");
    await shotAtAllViewports(page, "step1", "ads-tab");

    await page.getByRole("button", { name: /TikTok Creative Center \(ranked top ads\)/i }).click();
    await expect(page.getByText(/ranked ads only, not every ad/i)).toBeVisible();
    await expectCleanText(page, "the tiktok tab");
    await shotAtAllViewports(page, "step1", "tiktok-tab");

    await page.getByRole("button", { name: /^Check progress/i }).click();
    await expect(page.getByText(/Ads per competitor/i)).toBeVisible();
    await expectCleanText(page, "the check popup");
    await shotAtAllViewports(page, "step1", "check-popup");
    logKnownErrors(errors, "check popup");
  });

  test("the check result line uses the real middle dot", async ({ page }) => {
    const errors = watchErrors(page);
    await installApiMocks(page);
    await page.goto("/competitors");
    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
    await page.getByRole("button", { name: /^Check progress/i }).click();
    await page.getByRole("button", { name: /^Start check/i }).click();
    // "Completed · cost $0.0442" — the middle dot, never "Â·".
    await expect(page.getByText(/Completed\s*\u00b7\s*cost/i)).toBeVisible({ timeout: 20_000 });
    await expectCleanText(page, "the check result line");
    await shotAtAllViewports(page, "step1", "check-result");
    logKnownErrors(errors, "check result");
  });
});
