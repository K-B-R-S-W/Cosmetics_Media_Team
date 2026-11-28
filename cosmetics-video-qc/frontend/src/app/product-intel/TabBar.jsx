"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The four Product Intel tabs.
 *
 * CHECKPOINT 11C 1.3: this copies the Competitor Intel tab treatment — icon,
 * label and a count badge in a bordered pill — rather than the plain pill used
 * before. The values come from `app/competitors/page.jsx` (padding 10px 20px,
 * radius 10, 13px / 700, active background rgba(255,255,255,0.08) with a
 * var(--border-subtle) border) and are reproduced here so the reference page
 * and globals.css stay untouched.
 *
 * The strip scrolls rather than wrapping, and the selected tab is kept in view.
 */
const TAB_STYLE = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: "10px 20px",
  borderRadius: 10,
  fontSize: 13,
  fontWeight: 700,
  cursor: "pointer",
  transition: "all 0.2s ease",
  whiteSpace: "nowrap",
};

const BADGE_STYLE = {
  fontSize: 11,
  padding: "2px 6px",
  borderRadius: 4,
  background: "rgba(255,255,255,0.06)",
  color: "var(--text-muted)",
};

export default function TabBar({ tabs, active, onChange }) {
  const [atEnd, setAtEnd] = useState(false);
  const stripRef = useRef(null);
  const selectedRef = useRef(null);

  const onScroll = useCallback(() => {
    const strip = stripRef.current;
    if (!strip) return;
    setAtEnd(strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 4);
  }, []);

  useEffect(() => {
    const strip = stripRef.current;
    const button = selectedRef.current;
    if (strip && button) {
      const left = button.offsetLeft;
      const right = left + button.offsetWidth;
      if (left < strip.scrollLeft) {
        strip.scrollTo({ left: Math.max(0, left - 8), behavior: "smooth" });
      } else if (right > strip.scrollLeft + strip.clientWidth) {
        strip.scrollTo({ left: right - strip.clientWidth + 8, behavior: "smooth" });
      }
    }
    onScroll();
  }, [active, onScroll]);

  function handleKeyDown(event) {
    const index = tabs.findIndex((tab) => tab.id === active);
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const delta = event.key === "ArrowRight" ? 1 : -1;
      const next = tabs[(index + delta + tabs.length) % tabs.length];
      onChange(next.id);
      const node = stripRef.current?.querySelector(`[data-tab="${next.id}"]`);
      node?.focus();
    }
  }

  return (
    <div className="pi-tabs-wrap" data-at-end={atEnd ? "true" : "false"}>
      <nav
        className="pi-tabs"
        role="tablist"
        aria-label="Product Intel tabs"
        ref={stripRef}
        onScroll={onScroll}
        onKeyDown={handleKeyDown}
        style={{
          display: "flex",
          flexWrap: "nowrap",
          gap: 8,
          marginBottom: 24,
          borderBottom: "1px solid var(--border-subtle)",
          paddingBottom: 12,
          overflowX: "auto",
        }}
      >
        {tabs.map((tab) => {
          const selected = active === tab.id;
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              data-tab={tab.id}
              ref={selected ? selectedRef : null}
              onClick={() => onChange(tab.id)}
              style={{
                ...TAB_STYLE,
                background: selected ? "rgba(255,255,255,0.08)" : "transparent",
                border: selected ? "1px solid var(--border-subtle)" : "1px solid transparent",
                color: selected ? "#fff" : "var(--text-secondary)",
              }}
            >
              {Icon ? (
                <Icon size={16} color={selected ? "var(--accent-pink)" : "var(--text-muted)"} />
              ) : null}
              <span>{tab.label}</span>
              {typeof tab.count === "number" ? (
                <span style={BADGE_STYLE} data-testid={`tab-count-${tab.id}`}>
                  {tab.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>
    </div>
  );
}
