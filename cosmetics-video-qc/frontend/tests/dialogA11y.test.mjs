import test from "node:test";
import assert from "node:assert/strict";

import {
  FOCUSABLE_SELECTOR,
  bodyOverflowFor,
  initialFocusIndex,
  isEscapeKey,
  isOverlayClick,
  nextFocusIndex,
} from "../src/lib/dialogA11y.js";

test("Esc closes the dialog whatever spelling the browser reports", () => {
  assert.equal(isEscapeKey({ key: "Escape" }), true);
  assert.equal(isEscapeKey({ key: "Esc" }), true);
  assert.equal(isEscapeKey({ keyCode: 27 }), true);
  assert.equal(isEscapeKey({ key: "Enter" }), false);
  assert.equal(isEscapeKey(null), false);
});

test("only a click on the backdrop itself closes the dialog", () => {
  const backdrop = {};
  assert.equal(isOverlayClick({ target: backdrop, currentTarget: backdrop }), true);
  const panel = {};
  assert.equal(isOverlayClick({ target: panel, currentTarget: backdrop }), false);
  assert.equal(isOverlayClick(null), false);
});

test("the focus trap wraps at both ends", () => {
  assert.equal(nextFocusIndex(0, 3), 1);
  assert.equal(nextFocusIndex(2, 3), 0, "Tab on the last element goes to the first");
  assert.equal(nextFocusIndex(0, 3, true), 2, "Shift+Tab on the first goes to the last");
  assert.equal(nextFocusIndex(1, 3, true), 0);
  assert.equal(nextFocusIndex(-1, 3), 0, "nothing focused yet");
  assert.equal(nextFocusIndex(-1, 3, true), 2);
  assert.equal(nextFocusIndex(0, 0), -1, "a dialog with nothing focusable");
});

test("the page scroll is locked behind an open dialog", () => {
  assert.equal(bodyOverflowFor(true), "hidden");
  assert.equal(bodyOverflowFor(false), "");
  assert.equal(initialFocusIndex(4), 0);
  assert.equal(initialFocusIndex(0), -1);
});

test("the focusable selector covers the controls the dialogs use", () => {
  for (const part of ["a[href]", "button:not([disabled])", "input", "select", "[tabindex]"]) {
    assert.ok(FOCUSABLE_SELECTOR.includes(part), `${part} must be focusable`);
  }
});
