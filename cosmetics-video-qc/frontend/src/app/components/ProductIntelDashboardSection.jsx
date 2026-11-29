"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, ChevronDown, ChevronRight, Store, TrendingDown } from "lucide-react";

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
 */

function Card({ children, style }) {
  return (
    <div
      className="glass-panel"
      style={{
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
      {children}
    </div>
  );
}

function BlockTitle({ icon: Icon, title, href, hint }) {
  return (
    <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "10px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "9px", minWidth: 0 }}>
        <span
          style={{
            width: "30px",
            height: "30px",
            borderRadius: "9px",
            flexShrink: 0,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            background: "linear-gradient(135deg, rgba(6,182,212,0.20), rgba(56,189,248,0.08))",
            border: "1px solid rgba(6,182,212,0.30)",
          }}
        >
          <Icon size={15} color="#67e8f9" />
        </span>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: "13px", fontWeight: 800, color: "#fff", lineHeight: 1.25 }}>{title}</div>
          {hint ? (
            <div style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "2px" }}>{hint}</div>
          ) : null}
        </div>
      </div>
      {href ? (
        <Link
          href={href}
          aria-label={`Open ${title} in Product Intel`}
          style={{ color: "var(--accent)", display: "inline-flex", flexShrink: 0 }}
        >
          <ArrowUpRight size={14} />
        </Link>
      ) : null}
    </div>
  );
}

function lkr(value) {
  if (!Number.isFinite(Number(value))) return "--";
  return `LKR ${Math.round(Number(value)).toLocaleString()}`;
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
      style={{ position: "relative", height: "8px", background: "rgba(255,255,255,0.06)", borderRadius: "999px", overflow: "hidden" }}
    >
      <div style={{ position: "absolute", left: "50%", top: 0, bottom: 0, width: "1px", background: "rgba(255,255,255,0.25)" }} />
      <div
        style={{
          position: "absolute",
          top: 0,
          bottom: 0,
          [cheaper ? "right" : "left"]: "50%",
          width: `${width}%`,
          background: cheaper
            ? "linear-gradient(90deg, rgba(248,113,113,0.55), rgba(248,113,113,0.95))"
            : "linear-gradient(90deg, rgba(110,231,183,0.95), rgba(110,231,183,0.55))",
        }}
      />
    </div>
  );
}

/**
 * One row in "Biggest gaps".
 *
 * CHECKPOINT 14 D14.1a. The real screenshot showed a long product title running
 * out of the card into the next one, and the "+99.5%" pill overlapping the title.
 * The cause is a flex row whose text child could not shrink: without `minWidth:0`
 * a nowrap child refuses to shrink and overflows its parent.
 *
 * So the row is a two-line grid:
 *   line 1  the title (ellipsis, tooltip with the full text) + a FIXED-WIDTH pill
 *   line 2  store, then the two prices
 * The pill column is a fixed 62px so the numbers line up down the card and can
 * never grow into the title.
 */
function GapRow({ row }) {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) 62px",
        columnGap: "8px",
        rowGap: "2px",
        alignItems: "baseline",
      }}
      data-testid="pi-gap-row"
    >
      <span
        title={row.product}
        style={{
          color: "#fff",
          fontSize: "12px",
          minWidth: 0,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {row.product}
      </span>
      <span
        style={{
          color: row.gap_pct < 0 ? "#fca5a5" : "#6ee7b7",
          fontVariantNumeric: "tabular-nums",
          whiteSpace: "nowrap",
          fontWeight: 700,
          fontSize: "12px",
          textAlign: "right",
          // Fixed column, so a 4-digit gap cannot push the title aside.
          overflow: "hidden",
        }}
        data-testid="pi-gap-pill"
      >
        {gapText(row.gap_pct)}
      </span>
      <span
        title={`${row.store} · ${lkr(row.their_price)} vs ours ${lkr(row.our_price)}`}
        style={{
          fontSize: "11px",
          color: "var(--text-muted)",
          gridColumn: "1 / -1",
          minWidth: 0,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {row.store} · {lkr(row.their_price)} vs ours {lkr(row.our_price)}
      </span>
    </div>
  );
}

function Skeleton() {
  return (
    <div data-testid="pi-dashboard-skeleton" style={{ display: "grid", gap: "16px" }}>
      <div className="glass-panel" style={{ padding: "18px", height: "86px", opacity: 0.5 }} />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "16px" }}>
        {[0, 1, 2, 3].map((key) => (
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

function BrandRow({ brand, open, onToggle }) {
  const rank = brand.our_rank ? `we are #${brand.our_rank} of ${brand.stores_carrying}` : "not carried";
  return (
    <div style={{ borderTop: "1px solid var(--border-subtle)" }}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
          padding: "9px 2px",
          background: "transparent",
          border: 0,
          color: "#fff",
          cursor: "pointer",
          fontSize: "12px",
          textAlign: "left",
        }}
      >
        <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{brand.brand}</span>
        </span>
        <span style={{ color: "var(--text-secondary)", fontSize: "11px", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
          {rank} · {brand.our_products} of ours
        </span>
      </button>
      {open ? (
        <div style={{ display: "grid", gap: "4px", padding: "0 2px 10px 20px" }}>
          {brand.stores.map((store) => (
            <div
              key={store.store}
              style={{
                display: "flex",
                justifyContent: "space-between",
                gap: "8px",
                fontSize: "11px",
                color: store.is_ours ? "#a5f3fc" : "var(--text-secondary)",
                fontWeight: store.is_ours ? 700 : 400,
              }}
            >
              <span>
                {store.store}
                {store.is_ours ? " (us)" : ""}
                {store.partial_scan ? " · partial scan" : ""}
              </span>
              <span style={{ fontVariantNumeric: "tabular-nums" }}>
                {store.in_stock} in stock · {store.out_of_stock} out
              </span>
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
  const gaps = data?.biggest_gaps || [];
  const changes = data?.latest_changes || [];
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
            // auto-rows:1fr makes the four cards ONE height, which is what the
            // owner asked for: the tallest block sets it and the others fill it
            // rather than leaving ragged bottoms.
            gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
            gridAutoRows: "1fr",
            gap: "16px",
          }}
        >
          <Card>
            <BlockTitle
              icon={TrendingDown}
              title="Biggest gaps"
              hint="Verified in-stock pairs"
              href="/product-intel?tab=prices"
            />
            {gaps.length === 0 ? (
              <p style={{ fontSize: "12px", color: "var(--text-secondary)" }}>No verified gaps yet.</p>
            ) : (
              gaps.map((row) => <GapRow key={`${row.product}-${row.store}`} row={row} />)
            )}
          </Card>

          <Card>
            <BlockTitle icon={ArrowUpRight} title="Latest changes" hint="Price and stock events" href="/product-intel?tab=changes" />
            {changes.length === 0 ? (
              <p style={{ fontSize: "12px", color: "var(--text-secondary)" }}>No recorded changes yet.</p>
            ) : (
              changes.map((row, index) => (
                <div key={`${row.product}-${index}`} style={{ fontSize: "12px", display: "grid", gap: "1px", minWidth: 0 }}>
                  <span
                    title={row.product}
                    style={{ color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}
                  >
                    {row.product}
                  </span>
                  <span style={{ fontSize: "11px", color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {row.store} · {row.change}
                    {row.at ? ` · ${row.at}` : ""}
                  </span>
                </div>
              ))
            )}
          </Card>

          <Card>
            <BlockTitle icon={Store} title="Competitor brand ranking" hint="Priority brands" href="/product-intel?tab=brands" />
            {brands.length === 0 ? (
              <p style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                No priority-brand matches yet.
              </p>
            ) : (
              <div>
                {brands.map((brand) => (
                  <BrandRow
                    key={brand.brand}
                    brand={brand}
                    open={openBrand === brand.brand}
                    onToggle={() => setOpenBrand(openBrand === brand.brand ? null : brand.brand)}
                  />
                ))}
              </div>
            )}
          </Card>

          <Card>
            <BlockTitle icon={TrendingDown} title="Price gap by store" hint="Median gap, around parity" href="/product-intel?tab=prices" />
            {storeGaps.length === 0 ? (
              <p style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                Not enough verified pairs per store yet.
              </p>
            ) : (
              <div style={{ display: "grid", gap: "9px" }}>
                {storeGaps.map((row) => (
                  <div key={row.store} style={{ display: "grid", gap: "3px", minWidth: 0 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", gap: "8px", minWidth: 0 }}>
                      <span style={{ color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
                        {row.store}
                        {row.partial_scan ? " · partial scan" : ""}
                      </span>
                      <span style={{ color: "var(--text-secondary)", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", flexShrink: 0 }}>
                        {gapText(row.median_gap_pct)} · n={row.samples}
                      </span>
                    </div>
                    <DivergingBar pct={row.median_gap_pct} max={maxGap} />
                  </div>
                ))}
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10px", color: "var(--text-muted)" }}>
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
          </Card>
        </div>
      ) : null}
    </section>
  );
}
