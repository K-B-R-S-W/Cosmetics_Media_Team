"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Store,
  TrendingDown,
} from "lucide-react";

/**
 * CHECKPOINT 12 G — "Competitor store intelligence" on the Dashboard.
 *
 * WHY THIS FILE IS SHAPED THIS WAY
 *   The Dashboard already carries several heavy sections, and the owner's first
 *   requirement is that this one must not slow it down. So:
 *
 *   * the DATA is fetched only once the section scrolls near the viewport
 *     (IntersectionObserver), so a visitor who never scrolls never pays for it;
 *   * the section owns its own skeleton and its own error state, so a slow or
 *     broken Product Intel cannot affect any other card;
 *   * the endpoint answers 200 with `available: false` on failure, so even a
 *     thrown request becomes a quiet empty state rather than an error boundary.
 *
 *   No images are used here (the owner asked for none), every block carries the
 *   matching Product Intel tab as a link, and no id is ever rendered.
 *
 *   2026-11-29 visual pass: rank badges, stock-share bars and a footer link per
 *   card. Presentation only: the payload, the lazy load and every test id are
 *   unchanged, and nothing here fetches an image.
 *
 *   2026-11-30: the "Biggest gaps" and "Latest changes" cards were removed, so
 *   only "Competitor brand ranking" and "Price gap by store" render. The endpoint
 *   still returns biggest_gaps / latest_changes; the UI simply ignores them.
 */

// One accent per card, so the two cards read as a set but are told apart at a glance.
const TONE = {
  brands: { fg: "#c4b5fd", line: "rgba(167,139,250,0.65)", tile: "rgba(167,139,250,0.14)", edge: "rgba(167,139,250,0.32)" },
  stores: { fg: "#67e8f9", line: "rgba(6,182,212,0.65)", tile: "rgba(6,182,212,0.14)", edge: "rgba(6,182,212,0.30)" },
};
const GOOD = "#6ee7b7";
const BAD = "#fca5a5";
const noLine = { textDecoration: "none" };

// Medal colours for the top three brands; everything else stays neutral.
const MEDAL = {
  1: { fg: "#fde68a", bg: "rgba(250,204,21,0.16)", edge: "rgba(250,204,21,0.45)" },
  2: { fg: "#e2e8f0", bg: "rgba(203,213,225,0.14)", edge: "rgba(203,213,225,0.38)" },
  3: { fg: "#fdba74", bg: "rgba(251,146,60,0.14)", edge: "rgba(251,146,60,0.38)" },
};

// Hover, focus and motion live in one scoped block (inline styles cannot do :hover).
// Transitions are short and switch off for visitors who ask for reduced motion.
const SCOPED_CSS = `
.pid-brand-row { transition: background-color 160ms ease; border-radius: 10px; }
.pid-brand-row:hover { background: rgba(255,255,255,0.035); }
.pid-brand-row[data-open="true"] { background: rgba(167,139,250,0.07); box-shadow: inset 2px 0 0 rgba(167,139,250,0.65); }
.pid-brand-btn:focus-visible { outline: 2px solid rgba(167,139,250,0.7); outline-offset: 1px; border-radius: 8px; }
.pid-stock-fill, .pid-gap-fill { transition: width 420ms cubic-bezier(0.22, 1, 0.36, 1); }
.pid-gap-row { padding: 7px 8px; margin: 0 -8px; border-radius: 10px; transition: background-color 160ms ease; }
.pid-gap-row:hover { background: rgba(255,255,255,0.035); }
.pid-footer { transition: gap 160ms ease, opacity 160ms ease; }
.pid-footer:hover { gap: 8px; opacity: 0.85; }
@media (prefers-reduced-motion: reduce) {
  .pid-brand-row, .pid-stock-fill, .pid-gap-fill, .pid-gap-row, .pid-footer { transition: none; }
}
`;

function Card({ children, style, tone }) {
  return (
    <div
      className="glass-panel"
      style={{
        position: "relative",
        padding: "18px",
        display: "flex",
        flexDirection: "column",
        gap: "12px",
        // min-width:0 is what lets a grid child shrink below its content width.
        // Without it a long product title pushed the card wider than its track and
        // the text overflowed into the next card.
        minWidth: 0,
        overflow: "hidden",
        ...style,
      }}
    >
      {tone ? (
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: "2px",
            background: `linear-gradient(90deg, ${tone.line}, transparent 75%)`,
          }}
        />
      ) : null}
      {children}
    </div>
  );
}

function BlockTitle({ icon: Icon, title, hint, tone, count }) {
  return (
    <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "10px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0 }}>
        <span
          style={{
            width: "34px",
            height: "34px",
            borderRadius: "10px",
            flexShrink: 0,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            background: tone.tile,
            border: `1px solid ${tone.edge}`,
          }}
        >
          <Icon size={16} color={tone.fg} />
        </span>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: "14px", fontWeight: 800, color: "#fff", lineHeight: 1.25 }}>{title}</div>
          {hint ? <div style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "2px" }}>{hint}</div> : null}
        </div>
      </div>
      {Number.isFinite(count) && count > 0 ? (
        <span
          style={{
            fontSize: "11px",
            fontWeight: 700,
            color: tone.fg,
            background: tone.tile,
            border: `1px solid ${tone.edge}`,
            borderRadius: "999px",
            padding: "2px 9px",
            fontVariantNumeric: "tabular-nums",
            flexShrink: 0,
          }}
        >
          {count}
        </span>
      ) : null}
    </div>
  );
}

/** The link at the foot of a card, so the card's header stays clean. */
function CardFooter({ href, label, tone }) {
  return (
    <Link
      href={href}
      className="pid-footer"
      style={{
        ...noLine,
        marginTop: "auto",
        paddingTop: "10px",
        borderTop: "1px solid var(--border-subtle)",
        display: "inline-flex",
        alignItems: "center",
        gap: "5px",
        fontSize: "12px",
        fontWeight: 600,
        color: tone.fg,
      }}
    >
      {label} <ArrowUpRight size={13} />
    </Link>
  );
}

function Empty({ children }) {
  return <p style={{ fontSize: "12px", color: "var(--text-secondary)" }}>{children}</p>;
}

function gapText(pct) {
  if (!Number.isFinite(Number(pct))) return "--";
  const value = Number(pct);
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;
}

/** A diverging bar around parity: cheaper left, dearer right, 0 in the middle. */
function DivergingBar({ pct, max }) {
  const bound = Math.max(5, Math.abs(max || 0));
  const width = Math.min(50, (Math.abs(pct) / bound) * 50);
  const cheaper = pct < 0;
  return (
    <div
      aria-hidden="true"
      style={{
        position: "relative",
        height: "10px",
        background: "linear-gradient(180deg, rgba(0,0,0,0.28), rgba(255,255,255,0.05))",
        borderRadius: "999px",
        overflow: "hidden",
        boxShadow: "inset 0 1px 2px rgba(0,0,0,0.35)",
      }}
    >
      <div style={{ position: "absolute", left: "50%", top: 0, bottom: 0, width: "2px", marginLeft: "-1px", background: "rgba(255,255,255,0.45)", zIndex: 1 }} />
      <div
        className="pid-gap-fill"
        style={{
          position: "absolute",
          top: 1,
          bottom: 1,
          [cheaper ? "right" : "left"]: "50%",
          width: `${width}%`,
          borderRadius: cheaper ? "999px 0 0 999px" : "0 999px 999px 0",
          boxShadow: cheaper ? "0 0 10px rgba(248,113,113,0.35)" : "0 0 10px rgba(110,231,183,0.35)",
          background: cheaper
            ? "linear-gradient(90deg, rgba(248,113,113,0.55), rgba(248,113,113,0.95))"
            : "linear-gradient(90deg, rgba(110,231,183,0.95), rgba(110,231,183,0.55))",
        }}
      />
    </div>
  );
}

function Skeleton() {
  return (
    <div data-testid="pi-dashboard-skeleton" style={{ display: "grid", gap: "16px" }}>
      <div className="glass-panel" style={{ padding: "18px", height: "86px", opacity: 0.5 }} />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "16px" }}>
        {[0, 1].map((key) => (
          <div key={key} className="glass-panel" style={{ padding: "18px", height: "168px", opacity: 0.35 }} />
        ))}
      </div>
    </div>
  );
}

function EmptyState({ reason }) {
  return (
    <div
      className="glass-panel"
      style={{ padding: "22px", textAlign: "center" }}
      data-testid="pi-dashboard-empty"
    >
      <div style={{ fontSize: "13px", fontWeight: 700, color: "#fff" }}>Competitor store intelligence</div>
      <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "6px" }}>
        {reason || "No verified competitor matches yet."}
      </p>
      <Link
        href="/product-intel?tab=review"
        style={{ display: "inline-flex", alignItems: "center", gap: "5px", marginTop: "10px", fontSize: "12px", color: "var(--accent)" }}
      >
        Open Product Intel <ArrowUpRight size={12} />
      </Link>
    </div>
  );
}

/** A proportional bar: green is in stock, the dim remainder is out of stock. */
function StockBar({ inStock, total, widthPct }) {
  const share = total > 0 ? Math.min(100, (inStock / total) * 100) : 0;
  return (
    <div aria-hidden="true" style={{ height: "8px", width: `${Math.max(6, widthPct)}%`, borderRadius: "999px", background: "rgba(255,255,255,0.09)", overflow: "hidden", boxShadow: "inset 0 1px 2px rgba(0,0,0,0.3)" }}>
      <div className="pid-stock-fill" style={{ height: "100%", width: `${share}%`, borderRadius: "999px", background: "linear-gradient(90deg, rgba(110,231,183,0.65), rgba(110,231,183,0.95))" }} />
    </div>
  );
}

function BrandRow({ brand, open, onToggle }) {
  const medal = MEDAL[brand.our_rank] || null;
  const rankChip = brand.our_rank ? `#${brand.our_rank}` : "–";
  const rank = brand.our_rank ? `we are #${brand.our_rank} of ${brand.stores_carrying}` : "not carried";
  const biggest = Math.max(1, ...brand.stores.map((store) => store.total || store.in_stock + store.out_of_stock || 0));
  return (
    <div className="pid-brand-row" data-open={open ? "true" : "false"} style={{ borderTop: "1px solid var(--border-subtle)", flex: "1 1 auto", display: "flex", flexDirection: "column", justifyContent: "center" }}>
      <button
        type="button"
        className="pid-brand-btn"
        onClick={onToggle}
        aria-expanded={open}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "10px",
          padding: "9px 2px",
          background: "transparent",
          border: 0,
          color: "#fff",
          cursor: "pointer",
          fontSize: "12px",
          textAlign: "left",
          textDecoration: "none",
        }}
      >
        <span style={{ display: "inline-flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
          <span
            aria-hidden="true"
            style={{
              minWidth: "30px",
              textAlign: "center",
              padding: "2px 0",
              borderRadius: "7px",
              fontSize: "11px",
              fontWeight: 800,
              fontVariantNumeric: "tabular-nums",
              color: medal ? medal.fg : "var(--text-secondary)",
              background: medal ? medal.bg : "rgba(255,255,255,0.06)",
              border: `1px solid ${medal ? medal.edge : "transparent"}`,
            }}
          >
            {rankChip}
          </span>
          <span style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{brand.brand}</span>
        </span>
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            color: "var(--text-secondary)",
            fontSize: "11px",
            // Wraps instead of overflowing: at 390 the rank line is the widest part
            // of the row and used to push "of our products" off the card.
            whiteSpace: "normal",
            textAlign: "right",
            minWidth: 0,
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {rank} · {brand.our_products} of our products
          {open ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
        </span>
      </button>
      {open ? (
        <div style={{ display: "grid", gap: "7px", padding: "2px 2px 12px 38px" }}>
          {brand.stores.map((store) => (
            <div key={store.store} style={{ display: "grid", gap: "3px", minWidth: 0 }}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: "8px",
                  fontSize: "11px",
                  color: store.is_ours ? "#a5f3fc" : "var(--text-secondary)",
                  fontWeight: store.is_ours ? 700 : 400,
                }}
              >
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {store.store}
                  {store.is_ours ? " (us)" : ""}
                  {store.partial_scan ? " · partial scan" : ""}
                </span>
                {/* B: the counts are PRODUCTS, so the label says so. The old
                    "143 in stock · 55 out" read as a count of stores. It wraps
                    rather than overflowing at narrow widths. */}
                <span
                  style={{
                    fontVariantNumeric: "tabular-nums",
                    whiteSpace: "normal",
                    textAlign: "right",
                    minWidth: 0,
                  }}
                >
                  {store.in_stock} products in stock · {store.out_of_stock} out of stock
                </span>
              </div>
              <StockBar
                inStock={store.in_stock}
                total={store.total || store.in_stock + store.out_of_stock}
                widthPct={((store.total || store.in_stock + store.out_of_stock) / biggest) * 100}
              />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default function ProductIntelDashboardSection() {
  const [state, setState] = useState({ status: "idle", data: null });
  const [openBrand, setOpenBrand] = useState(null);
  const holderRef = useRef(null);
  const startedRef = useRef(false);

  const load = useCallback(async () => {
    setState((current) => (current.status === "ready" ? current : { status: "loading", data: null }));
    try {
      const response = await fetch("/api/product-intel/dashboard", {
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      if (!payload?.available) {
        setState({ status: "empty", data: payload });
        return;
      }
      setState({ status: "ready", data: payload });
    } catch {
      // A quiet empty state: this section must never disturb the Dashboard.
      setState({ status: "empty", data: null });
    }
  }, []);

  useEffect(() => {
    const node = holderRef.current;
    if (!node || startedRef.current) return undefined;
    // Only when the section is close to the viewport.
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting) && !startedRef.current) {
          startedRef.current = true;
          observer.disconnect();
          load();
        }
      },
      { rootMargin: "300px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [load]);

  const data = state.data;
  const brands = data?.brands || [];
  // Memoised so the dependency array below is stable; a fresh [] on every render
  // made the memo recompute every time.
  const storeGaps = useMemo(() => data?.store_gaps || [], [data]);
  const maxGap = useMemo(
    () => Math.max(0, ...storeGaps.map((row) => Math.abs(row.median_gap_pct || 0))),
    [storeGaps],
  );

  return (
    <section ref={holderRef} data-testid="pi-dashboard-section" style={{ marginBottom: "32px" }}>
      <style>{SCOPED_CSS}</style>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: "12px", marginBottom: "12px", flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "9px" }}>
          <Store size={17} color="#a5f3fc" />
          <h2 style={{ fontSize: "16px", fontWeight: 800, color: "#fff" }}>Competitor store intelligence</h2>
        </div>
        <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
          {data?.as_of ? `as of ${data.as_of} (Sri Lanka time)` : "as of --"}
        </span>
      </div>

      {state.status === "idle" || state.status === "loading" ? <Skeleton /> : null}
      {state.status === "empty" ? <EmptyState reason={data?.reason} /> : null}

      {state.status === "ready" ? (
        <div
          style={{
            display: "grid",
            // auto-rows:1fr makes the two cards ONE height, which is what the
            // owner asked for: the taller block sets it and the other fills it
            // rather than leaving a ragged bottom.
            gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, max(360px, calc(50% - 8px))), 1fr))",
            gridAutoRows: "1fr",
            gap: "16px",
          }}
        >
          <Card tone={TONE.brands}>
            <BlockTitle icon={Store} title="Competitor brand ranking" hint="Priority brands" tone={TONE.brands} count={brands.length} />
            {brands.length === 0 ? (
              <Empty>No priority-brand matches yet.</Empty>
            ) : (
              <div data-testid="pi-brand-list" style={{ flex: "1 1 auto", display: "flex", flexDirection: "column", minHeight: 0 }}>
                {brands.map((brand) => (
                  <BrandRow
                    key={brand.brand}
                    brand={brand}
                    open={openBrand === brand.brand}
                    onToggle={() => setOpenBrand(openBrand === brand.brand ? null : brand.brand)}
                  />
                ))}
                <div aria-hidden="true" style={{ display: "flex", gap: "14px", paddingTop: "10px", fontSize: "10px", color: "var(--text-muted)" }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}>
                    <span style={{ width: "14px", height: "6px", borderRadius: "999px", background: "rgba(110,231,183,0.9)" }} /> in stock
                  </span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}>
                    <span style={{ width: "14px", height: "6px", borderRadius: "999px", background: "rgba(255,255,255,0.14)" }} /> out of stock
                  </span>
                </div>
              </div>
            )}
            <CardFooter href="/product-intel?tab=brands" label="Brand presence" tone={TONE.brands} />
          </Card>

          <Card tone={TONE.stores}>
            <BlockTitle icon={TrendingDown} title="Price gap by store" hint="Median gap, around parity" tone={TONE.stores} />
            {storeGaps.length === 0 ? (
              <Empty>Not enough verified pairs per store yet.</Empty>
            ) : (
              <div data-testid="pi-gap-list" style={{ flex: "1 1 auto", display: "flex", flexDirection: "column", minHeight: 0 }}>
                {storeGaps.map((row) => {
                  const cheaper = row.median_gap_pct < 0;
                  return (
                    <div key={row.store} className="pid-gap-row" style={{ display: "grid", gap: "6px", minWidth: 0, flex: "1 1 auto", alignContent: "center" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "12px", gap: "8px", minWidth: 0 }}>
                        <span style={{ color: "#fff", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
                          {row.store}
                          {row.partial_scan ? " · partial scan" : ""}
                        </span>
                        <span
                          style={{
                            color: cheaper ? BAD : GOOD,
                            background: cheaper ? "rgba(248,113,113,0.12)" : "rgba(110,231,183,0.12)",
                            border: `1px solid ${cheaper ? "rgba(248,113,113,0.30)" : "rgba(110,231,183,0.30)"}`,
                            borderRadius: "999px",
                            padding: "1px 9px",
                            fontSize: "11px",
                            fontWeight: 800,
                            fontVariantNumeric: "tabular-nums",
                            whiteSpace: "nowrap",
                            flexShrink: 0,
                          }}
                        >
                          {gapText(row.median_gap_pct)}
                        </span>
                      </div>
                      <DivergingBar pct={row.median_gap_pct} max={maxGap} />
                    </div>
                  );
                })}
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10px", color: "var(--text-muted)", paddingTop: "4px" }}>
                  <span>cheaper than us</span>
                  <span>parity</span>
                  <span>dearer than us</span>
                </div>
              </div>
            )}
            {data?.store_gaps_hidden ? (
              <p style={{ fontSize: "10px", color: "var(--text-muted)" }}>
                {data.store_gaps_hidden} store{data.store_gaps_hidden === 1 ? "" : "s"} hidden: fewer than 5 verified pairs.
              </p>
            ) : null}
            <CardFooter href="/product-intel?tab=prices" label="Price comparison" tone={TONE.stores} />
          </Card>
        </div>
      ) : null}
    </section>
  );
}
