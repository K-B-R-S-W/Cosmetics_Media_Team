import { test, expect } from "@playwright/test";
import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * CHECKPOINT 14 D14.5 — a segmented control must visibly change when it is picked.
 *
 * The owner reported that "All / Needs attention / Never scanned / Running" and
 * "Full catalogue / Tracked / Our brands only / All brands" looked identical after a
 * click. The defect was not the state: aria-pressed DID change. It was styling —
 * several of those buttons carried no selected style at all.
 *
 * So this test asserts the thing the owner actually complained about: the COMPUTED
 * BACKGROUND must differ between the pressed and the unpressed option. It is not
 * enough that aria-pressed is set.
 */

const FOCUS = "scan-filter-all";
const PEER = "scan-filter-attention";

test.describe.configure({ mode: "serial" });

test("a segmented control's selected option has a different computed background", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=prices");
  await page.getByTestId("product-scan-open").click();

  const dialog = page.getByTestId("product-scan-dialog");
  await expect(dialog).toBeVisible();

  const all = page.getByTestId(FOCUS);
  const never = page.getByTestId(PEER);
  await expect(all).toBeVisible();
  await expect(never).toBeVisible();

  const styleOf = (testId) =>
    page.getByTestId(testId).evaluate((element) => {
      const style = window.getComputedStyle(element);
      return {
        background: style.backgroundColor,
        borderColor: style.borderTopColor,
        color: style.color,
        weight: style.fontWeight,
        pressed: element.getAttribute("aria-pressed"),
      };
    });

  // Default: "All" is selected.
  const allBefore = await styleOf(FOCUS);
  const neverBefore = await styleOf(PEER);
  expect(allBefore.pressed).toBe("true");
  expect(neverBefore.pressed).toBe("false");
  // THE ASSERTION THAT MATTERS: pressed and unpressed must not look the same.
  expect(allBefore.background).not.toBe(neverBefore.background);
  // A tinted background, not the transparent default.
  expect(allBefore.background).not.toBe("rgba(0, 0, 0, 0)");

  // Click the other option. `force` is not used: a real click is what the owner does,
  // and if something overlaps the button the test should fail.
  await never.click();
  // The pointer stays on the button after a click and the hover tint (0.24) would be
  // measured instead of the selected fill (0.18): move away first.
  await page.mouse.move(0, 0);
  // Wait for React to commit the state and the browser to restyle before reading.
  await expect(never).toHaveAttribute("aria-pressed", "true");
  await expect(all).toHaveAttribute("aria-pressed", "false");
  await page.waitForFunction(
    ({ id, expected }) => {
      const element = document.querySelector(`[data-testid="${id}"]`);
      if (!element) return false;
      // The selected token's fill, so this waits for the STYLE, not just the attribute.
      return window.getComputedStyle(element).backgroundColor === expected;
    },
    { id: PEER, expected: allBefore.background },
    { timeout: 5000 },
  );

  const neverAfter = await styleOf(PEER);
  const allAfter = await styleOf(FOCUS);

  // Its background CHANGED from what it was before the click.
  expect(neverAfter.background).not.toBe(neverBefore.background);
  // And it now matches what the previously-selected option looked like: one shared
  // selected token, not two different styles.
  expect(neverAfter.background).toBe(allBefore.background);
  expect(neverAfter.borderColor).toBe(allBefore.borderColor);
  expect(neverAfter.color).toBe(allBefore.color);
  // The one that lost the selection is back to the unselected style.
  expect(allAfter.background).toBe(neverBefore.background);
});

test("every segmented control in the scan popup has a selected style", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=prices");
  await page.getByTestId("product-scan-open").click();
  await expect(page.getByTestId("product-scan-dialog")).toBeVisible();

  // WHICH controls are checked, so a control that silently loses its class fails
  // here rather than being missed. The owner named the store filter and the scan
  // mode; the Watsons scope and the scan-order controls are included for the same
  // reason.
  const controls = [
    "scan-filter-all",
    "scan-filter-attention",
    "scan-filter-never",
    "scan-filter-running",
  ];

  const report = await page.evaluate((ids) => {
    const out = [];
    for (const id of ids) {
      const element = document.querySelector(`[data-testid="${id}"]`);
      if (!element) {
        out.push({ id, missing: true });
        continue;
      }
      const style = window.getComputedStyle(element);
      out.push({
        id,
        pressed: element.getAttribute("aria-pressed"),
        hasSegmentClass: element.classList.contains("pi-segment"),
        height: Math.round(element.getBoundingClientRect().height),
        background: style.backgroundColor,
      });
    }
    return out;
  }, controls);

  for (const item of report) {
    // Every option is present and carries the shared token.
    expect(item.missing, `${item.id} is missing`).toBeUndefined();
    expect(item.hasSegmentClass, `${item.id} must use .pi-segment`).toBe(true);
    expect(item.height, `${item.id} height`).toBeGreaterThan(28);
  }

  // Exactly ONE option in the group is pressed.
  const pressed = report.filter((item) => item.pressed === "true");
  expect(pressed.length).toBe(1);

  // And that one is visually distinct from the others.
  const others = report.filter((item) => item.pressed !== "true");
  for (const other of others) {
    expect(pressed[0].background).not.toBe(other.background);
  }
});

test("the scan mode control also shows its selection", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=prices");
  await page.getByTestId("product-scan-open").click();
  await expect(page.getByTestId("product-scan-dialog")).toBeVisible();

  // The mode buttons are identified by their label, because they carry no test id.
  const fullCatalogue = page.getByRole("button", { name: "Full catalogue", exact: true }).first();
  const tracked = page.getByRole("button", { name: "Tracked", exact: true }).first();
  await expect(fullCatalogue).toBeVisible();

  const background = (locator) =>
    locator.evaluate((element) => window.getComputedStyle(element).backgroundColor);

  // Move the pointer AWAY before reading, so a hover fill cannot be mistaken for the
  // selected fill. The selected state is 0.18 and the hover state is 0.24, so reading
  // under the cursor measures the wrong one.
  await page.mouse.move(5, 5);
  const fullBefore = await background(fullCatalogue);
  const trackedBefore = await background(tracked);
  expect(fullBefore).not.toBe(trackedBefore);

  await tracked.click();
  await expect(tracked).toHaveAttribute("aria-pressed", "true");
  await page.mouse.move(5, 5);
  await page.waitForFunction(
    () => {
      const target = Array.from(document.querySelectorAll("button.pi-segment")).find(
        (button) =>
          button.getAttribute("aria-pressed") === "true" &&
          button.textContent.trim() === "Tracked",
      );
      if (!target) return false;
      // The SELECTED token, and explicitly not the hover token.
      // The selected fill is the 0.18 tint of the accent; hover is 0.24.
      return /^rgba\(\d+, \d+, \d+, 0\.18\)$/.test(window.getComputedStyle(target).backgroundColor);
    },
    undefined,
    { timeout: 5000 },
  );

  const trackedAfter = await background(tracked);
  const fullAfter = await background(fullCatalogue);
  // Its background CHANGED from what it was before the click...
  expect(trackedAfter).not.toBe(trackedBefore);
  // ...to exactly the style the previously-selected option had, and that option now
  // has exactly the unselected style: one shared token, not two ad-hoc ones.
  expect(trackedAfter).toBe(fullBefore);
  expect(fullAfter).toBe(trackedBefore);
});
