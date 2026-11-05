/**
 * P4.2 — screenshot helper.
 *
 * Every state a step touches is captured at the three viewports the rule requires
 * (1440x900, 1024x768, 390x844) and stored under frontend/test-results/screens/<step>/,
 * which is gitignored.
 */
import path from "node:path";

export const VIEWPORTS = [
  { name: "1440x900", width: 1440, height: 900 },
  { name: "1024x768", width: 1024, height: 768 },
  { name: "390x844", width: 390, height: 844 },
];

/** Save one screenshot of the current page at its current viewport. */
export async function shot(page, step, name) {
  const viewport = page.viewportSize() || { width: 1440, height: 900 };
  const file = path.join("test-results", "screens", step, `${name}-${viewport.width}x${viewport.height}.png`);
  await page.screenshot({ path: file, fullPage: false, animations: "disabled" });
  return file;
}

/** Run `action` once per viewport, capturing a screenshot after each. */
export async function shotAtAllViewports(page, step, name, action) {
  const files = [];
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    if (action) await action(viewport);
    files.push(await shot(page, step, name));
  }
  return files;
}
