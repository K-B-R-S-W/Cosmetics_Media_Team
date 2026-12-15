"use client";

import { useRef, useState } from "react";
import { ChevronLeft, ChevronRight, LayoutGrid, GalleryHorizontal } from "lucide-react";

/**
 * P7 — a horizontal rail for one competitor (P10: generic, so posts reuse it).
 *
 * The cards keep their existing design; this only changes the container. It scroll-snaps,
 * supports the arrow buttons, keyboard arrows and native touch swipe, shows "3 / 12",
 * and has a "Show all" toggle that returns the old wrapped grid.
 *
 * P10 keeps `ads`/`renderAd`/`label="ads"` working unchanged (ads), and adds
 * `items`/`renderItem`/`plural`/`noun` for posts. The old `data-ad-rail-*` / `"Previous ad"`
 * hooks stay on every rail; `data-rail-*` is a generic alias for the new specs.
 */
export default function AdRail({
  ads,
  renderAd,
  label = "ads",
  items,
  renderItem,
  plural,
  noun,
}) {
  const railRef = useRef(null);
  const [index, setIndex] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const list = items || ads || [];
  const render = renderItem || renderAd || (() => null);
  const count = list.length;
  const labelPlural = plural || label;
  const labelSingular = noun || (label.endsWith("s") ? label.slice(0, -1) : label);

  const go = (delta) => {
    const rail = railRef.current;
    if (!rail) return;
    const card = rail.querySelector("[data-ad-rail-card]");
    const step = card ? card.getBoundingClientRect().width + 20 : 360;
    rail.scrollBy({ left: delta * step, behavior: "smooth" });
  };

  const onScroll = () => {
    const rail = railRef.current;
    if (!rail) return;
    const card = rail.querySelector("[data-ad-rail-card]");
    const step = card ? card.getBoundingClientRect().width + 20 : 360;
    setIndex(Math.max(0, Math.min(count - 1, Math.round(rail.scrollLeft / step))));
  };

  const onKeyDown = (event) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      go(-1);
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      go(1);
    }
  };

  if (showAll) {
    return (
      <div data-testid="ad-rail-all" data-rail-all>
        <div style={railHeaderStyle}>
          <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>{count} {labelPlural}</span>
          <button type="button" onClick={() => setShowAll(false)} style={toggleStyle}>
            <GalleryHorizontal size={12} /> Show slider
          </button>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(340px, 1fr))", gap: "20px" }}>
          {list.map((item) => (
            <div key={item.id} style={{ minWidth: 0 }}>{render(item)}</div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div data-testid="ad-rail" data-rail style={{ minWidth: 0, maxWidth: "100%" }}>
      {/* P10: wraps at narrow widths so the counter and the controls never leave the card. */}
      <div style={railHeaderStyle}>
        <span data-testid="ad-rail-index" data-rail-index style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)" }}>
          {count ? `${index + 1} / ${count}` : "0 / 0"}
        </span>
        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          {count > 1 && (
            <>
              <button
                type="button"
                onClick={() => go(-1)}
                aria-label={`Previous ${labelSingular}`}
                data-testid="ad-rail-prev"
                data-rail-prev
                style={arrowStyle}
              >
                <ChevronLeft size={14} />
              </button>
              <button
                type="button"
                onClick={() => go(1)}
                aria-label={`Next ${labelSingular}`}
                data-testid="ad-rail-next"
                data-rail-next
                style={arrowStyle}
              >
                <ChevronRight size={14} />
              </button>
              <button
                type="button"
                onClick={() => setShowAll(true)}
                style={toggleStyle}
                data-testid="ad-rail-show-all"
                data-rail-show-all
              >
                <LayoutGrid size={12} /> Show all
              </button>
            </>
          )}
        </div>
      </div>
      <div aria-hidden="true" style={{ height: "3px", borderRadius: "999px", background: "rgba(255,255,255,0.06)", margin: "0 0 10px", overflow: "hidden" }}>
        <div style={{ width: `${count ? Math.round(((index + 1) / count) * 100) : 0}%`, height: "100%", borderRadius: "999px", background: "rgba(var(--accent-rgb),0.65)", transition: "width 0.2s ease" }} />
      </div>
      <div
        ref={railRef}
        tabIndex={0}
        onScroll={onScroll}
        onKeyDown={onKeyDown}
        aria-label={`${labelPlural} slider`}
        className="rail-scroll"
        style={{
          display: "flex", gap: "20px", overflowX: "auto", overflowY: "hidden",
          scrollSnapType: "x mandatory", WebkitOverflowScrolling: "touch",
          paddingBottom: "8px", outline: "none",
        }}
      >
        {list.map((item) => (
          <div
            key={item.id}
            data-ad-rail-card
            data-rail-card
            style={{ flex: "0 0 min(340px, 86vw)", maxWidth: "100%", scrollSnapAlign: "start", minWidth: 0, alignSelf: "flex-start" }}
          >
            {render(item)}
          </div>
        ))}
      </div>
    </div>
  );
}

const railHeaderStyle = {
  display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between",
  gap: "8px", marginBottom: "8px", minHeight: "26px",
};

const arrowStyle = {
  background: "rgba(255,255,255,0.05)", border: "1px solid var(--border-subtle)",
  borderRadius: "7px", color: "var(--text-secondary)", cursor: "pointer",
  display: "grid", placeItems: "center", width: "28px", height: "26px",
};

const toggleStyle = {
  background: "rgba(255,255,255,0.04)", border: "1px solid var(--border-subtle)",
  borderRadius: "7px", color: "var(--text-secondary)", cursor: "pointer",
  display: "inline-flex", alignItems: "center", gap: "5px",
  fontSize: "11px", fontWeight: "700", padding: "4px 8px",
};
