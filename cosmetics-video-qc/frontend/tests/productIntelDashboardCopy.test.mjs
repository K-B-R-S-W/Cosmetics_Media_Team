/**
 * B: the Dashboard section counts PRODUCTS, and says so.
 *
 * "143 in stock · 55 out" read as a count of stores. It is now
 * "143 products in stock · 55 out of stock", and "198 of ours" is "198 of our
 * products". Both must wrap rather than overflow at narrow widths.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SECTION = path.join(ROOT, "src/app/components/ProductIntelDashboardSection.jsx");
const read = () => fs.readFileSync(SECTION, "utf8");

test("the stock line names products, in both directions", () => {
  const source = read();
  assert.match(source, /\{store\.in_stock\} products in stock · \{store\.out_of_stock\} out of stock/);
  // The OLD sentence ("N in stock · M out", with no "products" and a bare "out")
  // must be gone. Matched on the rendered halves, not on the words themselves.
  assert.equal(/\{store\.in_stock\} in stock/.test(source), false);
  assert.equal(/· \{store\.out_of_stock\} out\}/.test(source), false);
  assert.equal(/· \{store\.out_of_stock\} out\s*</.test(source), false);
});

test("the brand line says 'of our products'", () => {
  const source = read();
  assert.match(source, /\{brand\.our_products\} of our products/);
  // "of ours" as a standalone label is gone.
  assert.equal(/\{brand\.our_products\} of ours/.test(source), false);
});

test("neither line overflows: both wrap instead of using a fixed nowrap row", () => {
  const source = read();
  // The stock span used to be `whiteSpace: "nowrap"` with the whole line on one row.
  // It now wraps, so the numbers are never pushed off a narrow card.
  const stockStart = source.indexOf("products in stock");
  const stockBlock = source.slice(source.lastIndexOf("<span", stockStart), stockStart);
  assert.match(stockBlock, /whiteSpace: "normal"/);

  // The brand line wraps and may shrink inside the flex row.
  const brandStart = source.indexOf("{brand.our_products} of our products");
  const brandBlock = source.slice(source.lastIndexOf("<span", brandStart), brandStart);
  assert.match(brandBlock, /whiteSpace: "normal"/);
  assert.match(brandBlock, /minWidth: 0/);

  // A number must never be clipped to "…": the fix is wrapping, not truncation.
  assert.equal(/textOverflow: "ellipsis"/.test(stockBlock), false);
  assert.equal(/textOverflow: "ellipsis"/.test(brandBlock), false);
});
