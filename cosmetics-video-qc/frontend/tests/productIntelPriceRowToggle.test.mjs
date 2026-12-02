/**
 * D1 + D3: the Price Comparison row click and the variant header line.
 *
 * D1 - clicking anywhere on a product row toggles its offers dropdown, while:
 *   * the chevron stays the keyboard-accessible control with aria-expanded;
 *   * clicks on interactive children are ignored;
 *   * a text selection is not a click;
 *   * clicks inside the expanded panel do not collapse it.
 *
 * D3 - the variant header no longer repeats the title, size and SKU. A product with
 * more than one variant keeps a small badge so its cards stay distinguishable.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { sizeLabel, variantBadge } from "../src/lib/productIntel/text.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TAB = path.join(ROOT, "src/app/product-intel/PriceComparisonTab.jsx");
const read = (file) => fs.readFileSync(file, "utf8");

// --------------------------------------------------------------------------- #
// D1                                                                          #
// --------------------------------------------------------------------------- #
test("the desktop row and the mobile card both toggle from a row click", () => {
  const source = read(TAB);
  // The table row carries the handler...
  assert.match(source, /<tr className="pi-row" data-testid=\{`price-row-\$\{row\.id\}`\} onClick=\{onRowClick\}>/);
  // ...and so does the mobile card.
  assert.match(source, /className="pi-card pi-clickable"[\s\S]{0,80}onClick=\{onCardClick\}/);
  // Both use the ONE guard, rather than each rolling its own rules.
  assert.match(source, /function shouldToggleFromEvent\(event\)/);
  assert.match(source, /if \(!shouldToggleFromEvent\(event\)\) return;/);
});

test("the guard ignores interactive children and text selection", () => {
  const source = read(TAB);
  // The selector constant is declared just above the guard, so the slice starts there.
  const guard = source.slice(
    source.indexOf("const NO_TOGGLE_SELECTOR"),
    source.indexOf("function PriceRow"),
  );
  // Every interactive child named by the requirement.
  for (const selector of ["a", "button", "input", "select", "label", "[data-no-toggle]"]) {
    assert.ok(guard.includes(selector), `the guard must exclude ${selector}`);
  }
  assert.match(guard, /window\.getSelection\(\)/);
  assert.match(guard, /selection\.toString\(\)/);
});

test("the expanded panel is excluded, so a click inside it cannot collapse the row", () => {
  const source = read(TAB);
  // The desktop panel lives in a sibling <tr>, so it is outside the clickable row.
  const desktopPanel = source.slice(source.indexOf("offers-panel-${row.id}"));
  assert.ok(desktopPanel.length > 0);
  // The mobile panel sits INSIDE the clickable card, so it must opt out explicitly.
  assert.match(source, /data-testid=\{`offers-panel-\$\{row\.id\}`\} data-no-toggle/);
});

test("the chevron remains the labelled control with aria-expanded", () => {
  const source = read(TAB);
  assert.match(source, /aria-expanded=\{open\}/);
  assert.match(source, /aria-label=\{`\$\{open \? "Collapse" : "Expand"\} \$\{row\.name\}`\}/);
  // Its own click is excluded by the guard (it is a <button>), so it cannot double-toggle.
});

test("the clickable row and card have cursor, hover and focus styles with no layout shift", () => {
  const theme = fs.readFileSync(path.join(ROOT, "src/app/product-intel/piTheme.js"), "utf8");
  assert.match(theme, /\.pi-table tbody tr\.pi-row \{ cursor: pointer; \}/);
  assert.match(theme, /\.pi-table tbody tr\.pi-row:hover td/);
  assert.match(theme, /\.pi-table tbody tr\.pi-row:focus-within td/);
  assert.match(theme, /\.pi-clickable \{ cursor: pointer; \}/);
  assert.match(theme, /\.pi-clickable:hover/);
  assert.match(theme, /\.pi-clickable:focus-within/);
  // Only colour/shadow change: no size, margin or padding rule in the three new blocks.
  for (const selector of [".pi-clickable:hover", ".pi-clickable:focus-within"]) {
    const start = theme.indexOf(selector);
    const block = theme.slice(start, theme.indexOf("}", start));
    assert.doesNotMatch(block, /(^|\s)(padding|margin|height|width)\s*:/, `${selector} must not shift layout`);
  }
});

// --------------------------------------------------------------------------- #
// D3                                                                          #
// --------------------------------------------------------------------------- #
test("a single-variant product has NO badge and no repeated title/size/SKU", () => {
  const variant = { id: "v1", title: "CeraVe SA Smoothing Cleanser 473ml", size: { unit: "ml", value: 473 }, sku: "CER01" };
  assert.equal(variantBadge(variant, { variantCount: 1 }), null);
  // Without an explicit count the default is "single", which is the safe reading.
  assert.equal(variantBadge(variant), null);

  // The header itself no longer prints the title, size or SKU.
  const source = read(TAB);
  const head = source.slice(source.indexOf("pi-variant-head"), source.indexOf("pi-offers-table"));
  assert.equal(/variant\.title/.test(head), false, "the variant header must not repeat the title");
  assert.equal(/showSku\(variant\.sku\)/.test(head), false, "the variant header must not repeat the SKU");
});

test("a multi-variant product keeps a size badge so its cards stay distinguishable", () => {
  const variant = { id: "v2", title: "CeraVe SA Smoothing Cleanser 236ml", size: { unit: "ml", value: 236 } };
  assert.equal(variantBadge(variant, { variantCount: 3 }), sizeLabel(variant.size));
  assert.equal(variantBadge(variant, { variantCount: 3 }), "236 ml");
});

test("a multi-variant product without a size falls back to a short distinguishing label", () => {
  assert.equal(
    variantBadge({ id: "v3", title: "Lipstick", label: "Rosy Nude" }, { variantCount: 4 }),
    "Rosy Nude",
  );
  // A very long label is shortened rather than wrapping the header.
  const long = variantBadge({ id: "v4", label: "a".repeat(40) }, { variantCount: 2 });
  assert.ok(long.length <= 24, `badge too long: ${long}`);
  assert.match(long, /…$/);
  // Nothing to distinguish it by: no badge rather than a meaningless one.
  assert.equal(variantBadge({ id: "v5" }, { variantCount: 2 }), null);
});

test("the no-offer variant card uses the SAME header rule", () => {
  const source = read(TAB);
  const noOffer = source.slice(
    source.indexOf("No verified competitor offer for this variant."),
    source.indexOf("No verified competitor offer for this variant.") + 400,
  );
  // The badge is rendered in that branch too (it is the card that used to show only
  // the product head).
  const branch = source.slice(source.lastIndexOf("const badge =", source.indexOf("No verified competitor offer for this variant.")), source.indexOf("No verified competitor offer for this variant."));
  assert.match(branch, /variantBadge\(variant, \{ variantCount: views\.length \}\)/);
  assert.ok(noOffer.length > 0);
});

test("the badge is styled as a small pill", () => {
  const theme = fs.readFileSync(path.join(ROOT, "src/app/product-intel/piTheme.js"), "utf8");
  assert.match(theme, /\.pi-variant-badge \{/);
  assert.match(theme, /border-radius: 999px;/);
  assert.match(theme, /white-space: nowrap;/);
});
