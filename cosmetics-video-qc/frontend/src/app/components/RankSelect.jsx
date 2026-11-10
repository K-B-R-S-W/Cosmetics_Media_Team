"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";

/**
 * P15 — an accessible dropdown that replaces the native <select>.
 *
 * The native popup drew a white list with white options on the dark theme. This is a
 * button + listbox in the app's own tokens: ArrowUp/ArrowDown/Home/End move the active
 * option, Enter/Space select, Esc closes, a click outside closes, and the button keeps
 * `aria-expanded`/`aria-activedescendant` so a screen reader follows along.
 */
export default function RankSelect({
  label,
  value,
  options = [],
  onChange,
  testId,
  buttonTestId,
  describe,
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  // P16: the listbox is ~380px wide on desktop, but it must never run past the viewport
  // (at 390px the hints would be clipped instead of wrapping).
  const [listWidth, setListWidth] = useState(380);
  const rootRef = useRef(null);
  const buttonRef = useRef(null);
  const listId = useId();
  const current = options.find((option) => option.value === value) || options[0];

  const close = useCallback((restoreFocus = true) => {
    setOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (!rootRef.current?.contains(event.target)) close(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
    };
  }, [open, close]);

  const choose = (index) => {
    const option = options[index];
    if (!option) return;
    onChange?.(option.value);
    close();
  };

  const openList = () => {
    const index = options.findIndex((option) => option.value === value);
    setActive(index >= 0 ? index : 0);
    const left = rootRef.current?.getBoundingClientRect().left ?? 0;
    const available = typeof window === "undefined" ? 380 : Math.min(380, window.innerWidth - left - 12);
    setListWidth(Math.max(220, available));
    setOpen(true);
  };

  const onKeyDown = (event) => {
    if (!open && ["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
      event.preventDefault();
      openList();
      return;
    }
    if (!open) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(options.length - 1, index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActive(options.length - 1);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(active);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Tab") {
      close(false);
    }
  };

  return (
    <div ref={rootRef} style={{ position: "relative", display: "inline-block" }} data-testid={testId ? `${testId}-root` : undefined}>
      <span style={{ display: "inline-block", fontSize: "11px", color: "var(--text-muted)", marginRight: "6px", whiteSpace: "nowrap", minWidth: "max-content" }}>{label}</span>
      <button
        type="button"
        ref={buttonRef}
        data-testid={testId}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        onClick={() => (open ? close() : openList())}
        onKeyDown={onKeyDown}
        style={{
          display: "inline-flex", alignItems: "center", gap: "6px", minWidth: "150px", justifyContent: "space-between",
          background: "var(--bg-tertiary)", color: "var(--text-primary)", border: "1px solid var(--border-subtle)",
          borderRadius: "7px", padding: "4px 8px", fontSize: "11px", cursor: "pointer",
        }}
      >
        <span>{current?.label || "--"}</span>
        <ChevronDown size={12} style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform 0.15s ease" }} />
      </button>

      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label={label}
          data-testid={buttonTestId || "rank-listbox"}
          tabIndex={-1}
          style={{
            position: "absolute", zIndex: 40, top: "calc(100% + 4px)", left: 0, width: `${listWidth}px`, maxWidth: "92vw", maxHeight: "300px", overflowY: "auto",
            margin: 0, padding: "4px", listStyle: "none",
            background: "var(--bg-tertiary)", color: "var(--text-primary)", border: "1px solid var(--border-subtle)",
            borderRadius: "8px", boxShadow: "var(--glass-shadow)",
          }}
        >
          {options.map((option, index) => (
            <li
              key={option.value}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={option.value === value}
              data-testid="rank-option"
              onMouseEnter={() => setActive(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(index)}
              style={{
                padding: "6px 8px", borderRadius: "6px", cursor: "pointer", fontSize: "11px",
                background: index === active ? "rgba(244,63,94,0.14)" : "transparent",
                color: "var(--text-primary)",
                display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: "10px",
              }}
            >
              <span style={{ fontWeight: option.value === value ? 800 : 600, whiteSpace: "nowrap", flexShrink: 0 }}>{option.label}</span>
              {option.hint && <span style={{ color: "var(--text-muted)", fontSize: "10px", textAlign: "right", minWidth: 0, whiteSpace: "normal" }}>{option.hint}</span>}
            </li>
          ))}
        </ul>
      )}
      {describe && <span style={{ display: "none" }}>{describe}</span>}
    </div>
  );
}
