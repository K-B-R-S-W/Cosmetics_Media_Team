import fs from "node:fs/promises";
import path from "node:path";

import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

const OUT = path.resolve("..", "docs", "product-intel", "screenshots");
const WIDTHS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "820", width: 820, height: 1000 },
  { name: "390", width: 390, height: 844 },
];
const TABS = [
  { id: "overview", label: "overview" },
  { id: "prices", label: "prices" },
  { id: "brands", label: "brands" },
  { id: "changes", label: "changes" },
  { id: "review", label: "review" },
  { id: "stores", label: "stores" },
];

const findings = [];

// The Next.js development badge floats over page content and would appear in
// every screenshot. It is a dev-server overlay, not part of the app, so it is
// hidden for the capture run only (CSS, no app code changes).
async function hideDevBadge(page) {
  await page.addStyleTag({
    content: `
      nextjs-portal,
      [data-nextjs-toast],
      [data-next-badge-root],
      #__next-build-watcher,
      #next-logo { display: none !important; }
    `,
  }).catch(() => {});
}

async function capture(page, name) {
  await hideDevBadge(page);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
}

async function auditPage(page, label, width) {
  const result = await page.evaluate(() => {
    const issues = [];
    const docWidth = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > docWidth + 2) {
      issues.push({
        kind: "body_horizontal_overflow",
        detail: `${document.documentElement.scrollWidth} > ${docWidth}`,
      });
    }
    const clipped = [];
    for (const element of document.querySelectorAll("main *")) {
      const style = window.getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden") continue;
      if (style.overflow === "hidden" && element.scrollWidth > element.clientWidth + 2) {
        const text = (element.textContent || "").trim();
        if (text.length > 4) {
          clipped.push({ tag: element.tagName, text: text.slice(0, 60) });
        }
      }
    }
    if (clipped.length) issues.push({ kind: "clipped_text", items: clipped.slice(0, 5) });
    const outside = [];
    for (const element of document.querySelectorAll("button, a, input, select, [role=tab]")) {
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.right > window.innerWidth + 2 || rect.left < -2) {
        outside.push({
          tag: element.tagName,
          text: (element.textContent || element.getAttribute("aria-label") || "").trim().slice(0, 40),
          right: Math.round(rect.right),
        });
      }
    }
    if (outside.length) issues.push({ kind: "element_outside_viewport", items: outside.slice(0, 5) });
    const unlabelled = [];
    for (const element of document.querySelectorAll("button, [role=tab]")) {
      const text = (element.textContent || "").trim();
      const label = element.getAttribute("aria-label") || element.getAttribute("title");
      if (!text && !label) {
        unlabelled.push({ tag: element.tagName, outer: element.outerHTML.slice(0, 80) });
      }
    }
    if (unlabelled.length) issues.push({ kind: "control_without_label", items: unlabelled.slice(0, 5) });
    const lowContrast = [];
    for (const element of document.querySelectorAll("main p, main span, main td, main th, main label")) {
      const style = window.getComputedStyle(element);
      const color = style.color;
      const match = color.match(/rgba?\(([^)]+)\)/);
      if (!match) continue;
      const [r, g, b, a = 1] = match[1].split(",").map((value) => Number(value.trim()));
      if (a < 0.55) continue;
      const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      const text = (element.textContent || "").trim();
      if (luminance < 0.28 && text.length > 12) {
        lowContrast.push({ color, text: text.slice(0, 50) });
      }
    }
    if (lowContrast.length > 3) issues.push({ kind: "possible_low_contrast", items: lowContrast.slice(0, 5) });
    return issues;
  });
  for (const issue of result) findings.push({ label, width, ...issue });
  expect(result.filter((issue) => issue.kind === "body_horizontal_overflow")).toEqual([]);
}

test.beforeAll(async () => {
  await fs.mkdir(OUT, { recursive: true });
});

test.afterAll(async () => {
  await fs.writeFile(
    path.join(OUT, "..", "design-checks.json"),
    JSON.stringify(findings, null, 2),
  );
});

for (const viewport of WIDTHS) {
  test(`six tabs at ${viewport.name}px with real data`, async ({ page }) => {
    const consoleErrors = [];
    const failedRequests = [];
    page.on("pageerror", (error) => consoleErrors.push(error.message));
    page.on("response", (response) => {
      if (response.status() >= 500 && response.url().includes("/api/product-intel/")) {
        failedRequests.push(`${response.status()} ${response.url()}`);
      }
    });
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await installProductIntelMocks(page);
    for (const tab of TABS) {
      await page.goto(`/product-intel?tab=${tab.id}`);
      await page.waitForTimeout(1200);
      await capture(page, `${viewport.name}-${tab.label}-loaded`);
      await auditPage(page, `${tab.label}-loaded`, viewport.name);
    }
    expect(failedRequests).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test(`loading, empty and error states at ${viewport.name}px`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });

    // One mock for the whole test; state is chosen per request through a flag
    // so no two handlers ever compete for the same URL.
    let mode = "loading";
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    await page.route("**/api/product-intel/**", async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      if (path.endsWith("/version")) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: '{"version":"v1"}',
        });
      }
      if (mode === "loading") {
        await gate;
      }
      if (mode === "error" && path.endsWith("/brands")) {
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: '{"error":"boom"}',
        });
      }
      if (path.endsWith("/prices")) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            rows: [],
            total: 0,
            page: 1,
            pageSize: 50,
            pages: 1,
            filter_options: { brands: [], stores: [], families: [] },
            matching_coverage: { count: 0, denominator: 0, pct: null },
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: "{}",
      });
    });

    await page.goto("/product-intel");
    await page.waitForTimeout(700);
    await capture(page, `${viewport.name}-overview-loading`);

    mode = "empty";
    release();
    await page.goto("/product-intel?tab=prices");
    await page.waitForTimeout(900);
    await capture(page, `${viewport.name}-prices-empty`);

    mode = "error";
    await page.goto("/product-intel?tab=brands");
    await page.waitForTimeout(900);
    await capture(page, `${viewport.name}-brands-error`);
  });
}

test("dialogs, expanded row and focus visibility at 1440", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installProductIntelMocks(page);
  await page.goto("/product-intel");
  await page.getByTestId("product-scan-open").click();
  await page.waitForTimeout(400);
  await capture(page, "1440-dialog-scan");
  await page.getByTestId("product-scan-start").click();
  await expect(page.getByTestId("product-scan-progress")).toBeVisible();
  await page.waitForTimeout(800);
  await capture(page, "1440-dialog-progress");
  await page.getByTestId("product-scan-progress").getByRole("button", { name: "Close" }).click();

  await page.goto("/product-intel?tab=prices");
  await page.getByRole("button", { name: /Expand CeraVe/ }).click();
  await page.waitForTimeout(600);
  await capture(page, "1440-prices-expanded");

  await page.goto("/product-intel");
  await page.getByRole("button", { name: "How matching works" }).first().click();
  await expect(page.getByTestId("how-matching-dialog")).toBeVisible();
  await capture(page, "1440-dialog-how-matching");

  // One matching mode: no Strict/Expanded control may exist anywhere.
  await expect(page.getByRole("group", { name: "Match trust mode" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Expanded", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.goto("/product-intel?tab=review");
  await page.waitForTimeout(900);
  await expect(page.getByRole("button", { name: /^Expanded$/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Decided by rules/ })).toBeVisible();

  await page.keyboard.press("Tab");
  const focusVisible = await page.evaluate(() => {
    const active = document.activeElement;
    if (!active) return false;
    const style = window.getComputedStyle(active);
    return (
      style.outlineStyle !== "none" ||
      style.boxShadow !== "none" ||
      active.matches(":focus-visible")
    );
  });
  expect(focusVisible).toBe(true);
});
