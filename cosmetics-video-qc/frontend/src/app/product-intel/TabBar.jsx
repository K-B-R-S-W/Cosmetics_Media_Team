"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The four Product Intel tabs, using the same pill treatment as the rest of the
 * app. The strip scrolls rather than wrapping, and the selected tab is kept in
 * view; a right-edge fade shows there is more when the strip overflows.
 */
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
      // On a narrow screen centring would push the first tab partly off-screen,
      // so scroll only when the selected tab is not already fully visible.
      const left = button.offsetLeft;
      const right = left + button.offsetWidth;
      if (left < strip.scrollLeft) {
        strip.scrollTo({ left: Math.max(0, left - 8), behavior: "smooth" });
      } else if (right > strip.scrollLeft + strip.clientWidth) {
        strip.scrollTo({
          left: right - strip.clientWidth + 8,
          behavior: "smooth",
        });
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
      >
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active === tab.id}
            tabIndex={active === tab.id ? 0 : -1}
            className="pi-tab"
            data-tab={tab.id}
            ref={active === tab.id ? selectedRef : null}
            onClick={() => onChange(tab.id)}
          >
            {tab.label}
            {typeof tab.count === "number" ? <span className="pi-tab-count">{tab.count}</span> : null}
          </button>
        ))}
      </nav>
    </div>
  );
}
