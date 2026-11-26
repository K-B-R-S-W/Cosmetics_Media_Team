"use client";

import { useEffect, useRef, useState } from "react";

const inputStyle = {
  padding: "7px 9px",
  borderRadius: 8,
  border: "1px solid var(--border-subtle)",
  background: "rgba(15,18,26,0.9)",
  color: "var(--text-primary)",
  fontSize: 12,
};

/**
 * Search box that applies its value after a pause, so a filter change refetches
 * once per word instead of once per keystroke. The URL stays the source of
 * truth: an external change (Clear all, back button) is reflected immediately.
 */
export default function SearchInput({ value, onCommit, placeholder, delayMs = 300 }) {
  const [draft, setDraft] = useState(value || "");
  const timer = useRef(null);
  const committed = useRef(value || "");

  useEffect(() => {
    if ((value || "") !== committed.current) {
      committed.current = value || "";
      setDraft(value || "");
    }
  }, [value]);

  function onChange(next) {
    setDraft(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      committed.current = next;
      onCommit(next);
    }, delayMs);
  }

  return (
    <input
      value={draft}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          if (timer.current) clearTimeout(timer.current);
          committed.current = draft;
          onCommit(draft);
        }
      }}
      placeholder={placeholder}
      style={inputStyle}
    />
  );
}
