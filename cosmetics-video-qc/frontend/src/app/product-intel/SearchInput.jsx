"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Search box that applies its value after a pause, so a filter change refetches
 * once per word instead of once per keystroke. The URL stays the source of
 * truth: an external change (Clear all, back button) is reflected immediately.
 *
 * CHECKPOINT 13 D15.6: a search icon inside the field and an explicit clear
 * button, and the control takes the shared `.pi-control` geometry so it is the
 * same height and radius as the dropdowns beside it. The optional `icon` prop
 * lets a caller supply the same icon from its own import, so this file does not
 * add a dependency for one glyph.
 */
export default function SearchInput({
  value,
  onCommit,
  placeholder,
  delayMs = 300,
  icon = null,
  className = "pi-control",
  labelledBy = undefined,
  testId = undefined,
}) {
  const [draft, setDraft] = useState(value || "");
  const timer = useRef(null);
  const committed = useRef(value || "");
  const inputRef = useRef(null);

  useEffect(() => {
    if ((value || "") !== committed.current) {
      committed.current = value || "";
      setDraft(value || "");
    }
  }, [value]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  function commit(next) {
    if (timer.current) clearTimeout(timer.current);
    committed.current = next;
    onCommit(next);
  }

  function onChange(next) {
    setDraft(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      committed.current = next;
      onCommit(next);
    }, delayMs);
  }

  const hasValue = String(draft || "").length > 0;

  return (
    <span style={{ position: "relative", display: "flex", alignItems: "center", width: "100%" }}>
      {icon ? (
        <span
          aria-hidden="true"
          style={{
            position: "absolute",
            left: 11,
            display: "inline-flex",
            color: "var(--text-muted)",
            pointerEvents: "none",
          }}
        >
          {icon}
        </span>
      ) : null}
      <input
        ref={inputRef}
        value={draft}
        aria-labelledby={labelledBy}
        data-testid={testId}
        className={className}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            commit(draft);
          } else if (event.key === "Escape" && hasValue) {
            setDraft("");
            commit("");
          }
        }}
        placeholder={placeholder}
        style={{
          width: "100%",
          paddingLeft: icon ? 32 : 12,
          paddingRight: hasValue ? 30 : 12,
        }}
      />
      {hasValue ? (
        <button
          type="button"
          onClick={() => {
            setDraft("");
            commit("");
            inputRef.current?.focus();
          }}
          aria-label="Clear search"
          title="Clear search"
          style={{
            position: "absolute",
            right: 6,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            width: 20,
            height: 20,
            borderRadius: 6,
            border: 0,
            background: "transparent",
            color: "var(--text-muted)",
            cursor: "pointer",
            padding: 0,
          }}
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      ) : null}
    </span>
  );
}
