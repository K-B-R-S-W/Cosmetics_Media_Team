/**
 * Dialog accessibility helpers (P4.1 A2 follow-up).
 *
 * Pure functions so the two dialogs on the Competitor Intelligence page (the check
 * confirmation and the ad details sheet) share one behaviour for Esc, overlay clicks,
 * the focus trap and the page-scroll lock. No DOM is touched here; the components own
 * the refs.
 */

export const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "textarea:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

/** Esc (any browser spelling) closes the dialog. */
export function isEscapeKey(event) {
  if (!event) return false;
  return event.key === "Escape" || event.key === "Esc" || event.keyCode === 27;
}

/** A click on the backdrop itself (not on the dialog inside it) closes the dialog. */
export function isOverlayClick(event) {
  if (!event) return false;
  return Boolean(event.target) && event.target === event.currentTarget;
}

/**
 * Where focus goes on Tab/Shift+Tab inside a dialog of `length` focusable elements.
 * Wraps at both ends, which is what keeps focus inside the dialog.
 */
export function nextFocusIndex(current, length, shift = false) {
  if (!Number.isInteger(length) || length <= 0) return -1;
  const index = Number.isInteger(current) && current >= 0 && current < length ? current : -1;
  if (index === -1) return shift ? length - 1 : 0;
  const step = shift ? -1 : 1;
  return (index + step + length) % length;
}

/** The body's overflow while a dialog is open (page scroll is locked behind it). */
export function bodyOverflowFor(open) {
  return open ? "hidden" : "";
}

/** The element a dialog should focus when it opens (first focusable, else the panel). */
export function initialFocusIndex(length) {
  return Number.isInteger(length) && length > 0 ? 0 : -1;
}
