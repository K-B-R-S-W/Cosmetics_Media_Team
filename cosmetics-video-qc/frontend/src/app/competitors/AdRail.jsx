"use client";

import { useRef, useState } from "react";
import { ChevronLeft, ChevronRight, LayoutGrid, GalleryHorizontal } from "lucide-react";

/**
 * P7 — a horizontal ad rail for one competitor.
 *
 * The cards keep their existing design; this only changes the container. It scroll-snaps,
 * supports the arrow buttons, keyboard arrows and native touch swipe, shows "3 / 12",
 * and has a "Show all" toggle that returns the old wrapped grid.
 */
export default function AdRail({ ads = [], renderAd, label = "ads" }) {
  const railRef = useRef(null);
  const [index, setIndex] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const count = ads.length;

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
      <div data-testid="ad-rail-all">
        <div style={railHeaderStyle}>
          <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>{count} {label}</span>
          <button type="button" onClick={() => setShowAll(false)} style={toggleStyle}>
            <GalleryHorizontal size={12} /> Show slider
          </button>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(340px, 1fr))", gap: "20px" }}>
          {ads.map((ad) => (
            <div key={ad.id} style={{ minWidth: 0 }}>{renderAd(ad)}</div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div data-testid="ad-rail">
      <div style={railHeaderStyle}>
        <span data-testid="ad-rail-index" style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)" }}>
          {count ? `${index + 1} / ${count}` : "0 / 0"}
        </span>
        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          {count > 1 && (
            <>
              <button type="button" onClick={() => go(-1)} aria-label="Previous ad" style={arrowStyle} data-testid="ad-rail-prev">
                <ChevronLeft size={14} />
              </button>
              <button type="button" onClick={() => go(1)} aria-label="Next ad" style={arrowStyle} data-testid="ad-rail-next">
                <ChevronRight size={14} />
              </button>
              <button type="button" onClick={() => setShowAll(true)} style={toggleStyle} data-testid="ad-rail-show-all">
                <LayoutGrid size={12} /> Show all
              </button>
            </>
          )}
        </div>
      </div>
      <div
        ref={railRef}
        tabIndex={0}
        onScroll={onScroll}
        onKeyDown={onKeyDown}
        aria-label={`${label} slider`}
        style={{
          display: "flex", gap: "20px", overflowX: "auto", overflowY: "hidden",
          scrollSnapType: "x mandatory", WebkitOverflowScrolling: "touch",
          paddingBottom: "8px", outline: "none",
        }}
      >
        {ads.map((ad) => (
          <div
            key={ad.id}
            data-ad-rail-card
            style={{ flex: "0 0 min(340px, 86vw)", maxWidth: "100%", scrollSnapAlign: "start", minWidth: 0 }}
          >
            {renderAd(ad)}
          </div>
        ))}
      </div>
    </div>
  );
}

const railHeaderStyle = {
  display: "flex", alignItems: "center", justifyContent: "space-between",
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
