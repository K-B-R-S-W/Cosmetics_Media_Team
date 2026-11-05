"use client";

import { useEffect, useRef } from "react";
import {
  FOCUSABLE_SELECTOR,
  bodyOverflowFor,
  isEscapeKey,
  isOverlayClick,
  nextFocusIndex,
} from "@/lib/dialogA11y";

/**
 * The dialog wiring both popups on the Competitor Intelligence page share.
 *
 * Locks the page behind the dialog, traps Tab/Shift+Tab inside it, closes on Esc and
 * on an overlay click, and returns focus to the element that opened it. The decisions
 * themselves live in `@/lib/dialogA11y` (pure, unit-tested); this only touches the DOM.
 */
export function useDialogBehaviour(open, onClose) {
  const panelRef = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open || typeof document === "undefined") return undefined;
    const opener = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = bodyOverflowFor(true);

    const panel = panelRef.current;
    const focusables = () => (panel ? Array.from(panel.querySelectorAll(FOCUSABLE_SELECTOR)) : []);
    const first = focusables()[0];
    if (first && typeof first.focus === "function") first.focus();
    else if (panel && typeof panel.focus === "function") panel.focus();

    const onKeyDown = (event) => {
      if (isEscapeKey(event)) {
        event.preventDefault();
        closeRef.current?.();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusables();
      if (!items.length) return;
      const current = items.indexOf(document.activeElement);
      const next = nextFocusIndex(current, items.length, event.shiftKey);
      if (next >= 0) {
        event.preventDefault();
        items[next].focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.body.style.overflow = previousOverflow;
      if (opener && typeof opener.focus === "function") opener.focus();
    };
  }, [open]);

  return {
    panelRef,
    onOverlayClick: (event) => {
      if (isOverlayClick(event)) closeRef.current?.();
    },
  };
}
