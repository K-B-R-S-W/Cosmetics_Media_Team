"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The two Trends tabs (Latest Trends, Shortlist).
 *
 * Copied from product-intel/TabBar.jsx, which is not edited: same pill treatment,
 * same roving focus, same scroll-into-view, same keyboard handling. Only the
 * aria-label and the class prefix differ so the Trends page owns its own styles.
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

export default function TrendsTabBar({ tabs, active, onChange }) {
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
    <div className="tr-tabs-wrap" data-at-end={atEnd ? "true" : "false"}>
      <nav
        className="tr-tabs"
        role="tablist"
        aria-label="Trends tabs"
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
