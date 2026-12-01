import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * CHECKPOINT 17 Step 5: ONE button set in the Scan popup footer.
 *
 * Before this, Clear was `.pi-link-button` (no box, 12px), Stop / Scan all /
 * Rescan failed or partial used an inline object (34px, 12px/600, radius 8) and
 * Scan selected used PRIMARY_BUTTON_STYLE (34px, 12px/700, radius 10). The
 * Playwright pass asserts the computed styles; this test pins the source so the
 * classes cannot silently drift back to inline objects.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const THEME = path.resolve(HERE, "..", "src", "app", "product-intel", "piTheme.js");
const POPUP = path.resolve(HERE, "..", "src", "app", "product-intel", "ScanPopup.jsx");

function sharedButtonRule(css) {
  const start = css.indexOf(".pi-shell button.pi-btn-primary,");
  assert.notEqual(start, -1, "the shared .pi-btn-* rule must exist");
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  return css.slice(open + 1, close);
}

test("the four footer buttons share one geometry and differ only in colour", () => {
  const css = fs.readFileSync(THEME, "utf-8");
  const rule = sharedButtonRule(css);
  for (const declaration of [
    "height: 34px",
    "padding: 0 16px",
    "border-radius: 10px",
    "font-family: var(--font-sans)",
    "font-size: 12px",
    "font-weight: 600",
    "line-height: 14px",
  ]) {
    assert.ok(rule.includes(declaration), `the shared rule must set ${declaration}`);
  }
  // Each variant exists and only colour/border/background differ.
  for (const name of ["pi-btn-primary", "pi-btn-secondary", "pi-btn-ghost", "pi-btn-warn"]) {
    assert.ok(css.includes(`.pi-shell button.${name}`), `${name} must be defined`);
  }
});

test("the disabled look is shared, so Clear dims without an inline opacity", () => {
  const css = fs.readFileSync(THEME, "utf-8");
  const start = css.indexOf(".pi-shell button.pi-btn-primary:disabled");
  assert.notEqual(start, -1);
  const block = css.slice(start, css.indexOf("}", start));
  assert.match(block, /opacity: 0\.45/);
  assert.match(block, /cursor: not-allowed/);
});

test("the Scan popup footer uses the classes and no inline button objects", () => {
  const source = fs.readFileSync(POPUP, "utf-8");
  const start = source.indexOf('data-testid="scan-footer"');
  assert.notEqual(start, -1, "the footer must still exist");
  const footer = source.slice(start, source.indexOf("</div>\n        </div>", start));

  for (const className of ["pi-btn-ghost", "pi-btn-primary", "pi-btn-secondary"]) {
    assert.ok(footer.includes(className), `the footer must use .${className}`);
  }
  assert.ok(footer.includes("pi-btn-warn"), "the running Stop button must use .pi-btn-warn");
  assert.equal(footer.includes("secondaryButton"), false, "no inline secondary object in the footer");
  assert.equal(
    footer.includes("PRIMARY_BUTTON_STYLE"),
    false,
    "no inline primary object in the footer",
  );
  // Clear keeps its disabled behaviour: artefact-free, it is disabled when empty.
  assert.match(footer, /disabled=\{selected\.size === 0\}/);
});

test("the mobile footer rule still stretches every button to the column width", () => {
  const css = fs.readFileSync(THEME, "utf-8");
  assert.match(css, /\.pi-scan-dialog-footer \{ flex-direction: column; align-items: stretch; \}/);
  assert.match(css, /\.pi-scan-dialog-footer button \{ width: 100%; justify-content: center; \}/);
});
