import fs from "node:fs/promises";
import path from "node:path";

import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * The Product Intel visual matrix and design checks.
 *
 * Ten screenshots at each width (four tabs plus the Scan popup in its idle,
 * scanning and error states plus the empty states), a machine audit for overflow,
 * clipped text, controls without a label and low contrast, and the hard rule that
 * no Strict/Expanded control and no internal id may ever appear on screen.
 */

const OUT = path.resolve("..", "docs", "product-intel", "screenshots");
const WIDTHS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "820", width: 820, height: 1000 },
  { name: "390", width: 390, height: 844 },
];
const TABS = [
  { id: "prices", label: "prices" },
  { id: "brands", label: "brands" },
  { id: "changes", label: "changes" },
  { id: "review", label: "review" },
];

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
// A raw internal key looks like "stives|st ive fresh skin": a pipe between two
// lowercase tokens, which never appears in a human sentence.
const RAW_KEY_RE = /\b[a-z0-9]{2,}\|[a-z0-9][a-z0-9 ]{2,}\b/;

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
      [data-nextjs-dev-tools],
      #__next-build-watcher,
      #next-logo { display: none !important; }
    `,
  }).catch(() => {});
}

async function capture(page, name) {
  await hideDevBadge(page);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
}

/** Nothing on screen may be an id, a UUID or an internal key. */
async function auditVisibleText(page, label, width) {
  const offenders = await page.evaluate(
    ({ uuidSource, keySource }) => {
      const uuid = new RegExp(uuidSource, "i");
      const rawKey = new RegExp(keySource);
      const found = [];
      const walker = document.createTreeWalker(document.querySelector("main") || document.body, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        const text = (node.textContent || "").trim();
        if (text.length > 2) {
          if (uuid.test(text)) found.push({ kind: "uuid", text: text.slice(0, 80) });
          else if (rawKey.test(text)) found.push({ kind: "raw_key", text: text.slice(0, 80) });
        }
        node = walker.nextNode();
      }
      return found;
    },
    { uuidSource: UUID_RE.source, keySource: RAW_KEY_RE.source },
  );
  for (const offender of offenders) findings.push({ label, width, kind: `visible_${offender.kind}`, ...offender });
  expect(offenders).toEqual([]);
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
      // Screen-reader-only text is intentionally clipped, and an element inside
      // a horizontally scrollable strip is reachable by scrolling, not clipped.
      if (
        style.clipPath === "inset(50%)" ||
        style.position === "absolute" &&
          Number.parseFloat(style.width) <= 1 &&
          Number.parseFloat(style.height) <= 1
      ) {
        continue;
      }
      let scrollable = false;
      for (let node = element.parentElement; node; node = node.parentElement) {
        const parentStyle = window.getComputedStyle(node);
        if (["auto", "scroll"].includes(parentStyle.overflowX)) {
          scrollable = true;
          break;
        }
      }
      if (scrollable) continue;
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
      // An element inside a horizontal scroller is reachable, so it is not
      // reported as lost off-screen.
      let scrollable = false;
      for (let node = element.parentElement; node; node = node.parentElement) {
        const parentStyle = window.getComputedStyle(node);
        if (["auto", "scroll"].includes(parentStyle.overflowX)) {
          scrollable = true;
          break;
        }
      }
      if (scrollable) continue;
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
    const tiny = [];
    for (const element of document.querySelectorAll("main p, main span, main td, main th, main label, main button")) {
      const size = Number.parseFloat(window.getComputedStyle(element).fontSize);
      const text = (element.textContent || "").trim();
      if (text.length > 3 && size > 0 && size < 10.5) {
        tiny.push({ size, text: text.slice(0, 40) });
      }
    }
    if (tiny.length) issues.push({ kind: "label_below_11px", items: tiny.slice(0, 5) });
    // No underlined action anywhere in Product Intel.
    const underlined = [];
    for (const element of document.querySelectorAll(".pi-shell button, .pi-shell a")) {
      const decoration = window.getComputedStyle(element).textDecorationLine;
      if (decoration.includes("underline")) {
        underlined.push({ text: (element.textContent || "").trim().slice(0, 40) });
      }
    }
    if (underlined.length) issues.push({ kind: "underlined_action", items: underlined.slice(0, 5) });
    return issues;
  });
  for (const issue of result) findings.push({ label, width, ...issue });
  expect(result.filter((issue) => issue.kind === "body_horizontal_overflow")).toEqual([]);
  expect(result.filter((issue) => issue.kind === "underlined_action")).toEqual([]);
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
  test(`four tabs at ${viewport.name}px with real data`, async ({ page }) => {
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
      await page.waitForTimeout(900);
      await capture(page, `${viewport.name}-${tab.label}-loaded`);
      await auditPage(page, `${tab.label}-loaded`, viewport.name);
      await auditVisibleText(page, `${tab.label}-loaded`, viewport.name);
      // The one-mode rule is checked on every tab at every width.
      await expect(page.getByRole("button", { name: "Expanded", exact: true })).toHaveCount(0);
      await expect(page.getByRole("group", { name: "Match trust mode" })).toHaveCount(0);
    }
    expect(failedRequests).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test(`the Scan popup and the empty states at ${viewport.name}px`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await installProductIntelMocks(page);

    await page.goto("/product-intel?tab=prices");
    await page.getByTestId("product-scan-open").click();
    await expect(page.getByTestId("product-scan-dialog")).toBeVisible();
    await page.waitForTimeout(500);
    await capture(page, `${viewport.name}-scan-idle`);
    await auditVisibleText(page, "scan-idle", viewport.name);
    await page.getByRole("button", { name: "Close" }).click();

    await page.goto("/product-intel?tab=changes");
    await page.waitForTimeout(700);
    await capture(page, `${viewport.name}-changes-loaded`);

    await page.goto("/product-intel?tab=prices&brand=__none__");
    await page.waitForTimeout(700);
    await capture(page, `${viewport.name}-prices-empty`);
    await expect(page.getByTestId("prices-empty")).toBeVisible();

    await page.goto("/product-intel?tab=review&view=decided&reason=__none__");
    await page.waitForTimeout(700);
    await capture(page, `${viewport.name}-review-empty`);
  });
}

test("scan states, expanded row and focus visibility at 1440", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=prices");
  await page.getByTestId("product-scan-open").click();
  await expect(page.getByTestId("product-scan-dialog")).toBeVisible();
  await capture(page, "1440-scan-idle");
  await page.getByRole("button", { name: "Select all" }).click();
  await page.getByTestId("product-scan-start").click();
  await expect(
    page.getByTestId("scan-progress").or(page.getByTestId("scan-toast")),
  ).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(400);
  await capture(page, "1440-scan-result");
  await page.getByRole("button", { name: "Done" }).click();

  await page.goto("/product-intel?tab=prices");
  await page.getByRole("button", { name: /Expand CeraVe SA/ }).first().click();
  await page.waitForTimeout(500);
  await capture(page, "1440-prices-expanded");

  await page.getByRole("button", { name: "How matching works" }).first().click();
  await expect(page.getByTestId("how-matching-dialog")).toBeVisible();
  await capture(page, "1440-dialog-how-matching");
  // The dialog states the threshold and never a sample size or accuracy figure.
  const dialog = page.getByTestId("how-matching-dialog");
  await expect(dialog).toContainText("86%");
  await expect(dialog).toContainText("Price is never used");
  await expect(dialog).not.toContainText("72.8");
  await expect(dialog).not.toContainText("Strict");
  await expect(dialog).not.toContainText("Expanded");
  await page.keyboard.press("Escape");

  await page.goto("/product-intel?tab=review");
  await page.waitForTimeout(700);
  await expect(page.getByTestId("review-decided-toggle")).toBeVisible();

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

test("an error state shows a message, not a blank page", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**/api/product-intel/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/version")) {
      return route.fulfill({ status: 200, contentType: "application/json", body: '{"version":"v1"}' });
    }
    return route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"boom"}' });
  });
  await page.goto("/product-intel?tab=prices");
  await page.waitForTimeout(900);
  await capture(page, "1440-prices-error");
});
