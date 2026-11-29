"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  PackageCheck,
  PackageX,
  Sparkles,
  Store,
  Trash2,
  TrendingDown,
  TrendingUp,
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
 *   2026-11-29 visual pass: rank badges, tinted gap pills, event icons, stock-share
 *   bars and a footer link per card. Presentation only: the payload, the lazy load
 *   and every test id are unchanged, and nothing here fetches an image.
 */

// One accent per card, so the four cards read as a set but are told apart at a glance.
const TONE = {
  gaps: { fg: "#fca5a5", line: "rgba(248,113,113,0.65)", tile: "rgba(248,113,113,0.14)", edge: "rgba(248,113,113,0.32)" },
  changes: { fg: "#fcd34d", line: "rgba(251,191,36,0.65)", tile: "rgba(251,191,36,0.13)", edge: "rgba(251,191,36,0.30)" },
  brands: { fg: "#c4b5fd", line: "rgba(167,139,250,0.65)", tile: "rgba(167,139,250,0.14)", edge: "rgba(167,139,250,0.32)" },
  stores: { fg: "#67e8f9", line: "rgba(6,182,212,0.65)", tile: "rgba(6,182,212,0.14)", edge: "rgba(6,182,212,0.30)" },
};
const GOOD = "#6ee7b7";
const BAD = "#fca5a5";
const noLine = { textDecoration: "none" };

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
      style={{ position: "relative", height: "10px", background: "rgba(255,255,255,0.06)", borderRadius: "999px", overflow: "hidden" }}
    >
      <div style={{ position: "absolute", left: "50%", top: 0, bottom: 0, width: "2px", marginLeft: "-1px", background: "rgba(255,255,255,0.35)", zIndex: 1 }} />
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
 * CHECKPOINT 14 D14.1a. A long product title once ran out of the card, and the pill
 * overlapped it, because a flex text child with nowrap cannot shrink without
 * `minWidth:0`. So the row keeps a fixed-width pill column and a shrinkable text
 * column; the rank badge is a fixed 22px so the titles still line up.
 *
 * Red pill: the competitor is CHEAPER than us (a risk). Green: they are dearer.
 */
function GapRow({ row, rank }) {
  const cheaper = row.gap_pct < 0;
  const colour = cheaper ? BAD : GOOD;
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "22px minmax(0, 1fr) 68px",
        columnGap: "10px",
        rowGap: "2px",
        alignItems: "center",
        padding: "8px 8px",
        borderRadius: "10px",
        background: "rgba(255,255,255,0.03)",
        border: "1px solid var(--border-subtle)",
      }}
      data-testid="pi-gap-row"
    >
      <span
        aria-hidden="true"
        style={{
          gridRow: "1 / span 2",
          width: "22px",
          height: "22px",
          borderRadius: "7px",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "11px",
          fontWeight: 800,
          color: "var(--text-secondary)",
          background: "rgba(255,255,255,0.06)",
        }}
      >
        {rank}
      </span>
      <span
        title={row.product}
        style={{ color: "#fff", fontSize: "12px", fontWeight: 600, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
      >
        {row.product}
      </span>
      <span
        style={{
          gridRow: "1 / span 2",
          gridColumn: 3,
          justifySelf: "end",
          color: colour,
          background: cheaper ? "rgba(248,113,113,0.12)" : "rgba(110,231,183,0.12)",
          border: `1px solid ${cheaper ? "rgba(248,113,113,0.30)" : "rgba(110,231,183,0.30)"}`,
          borderRadius: "999px",
          padding: "3px 8px",
          fontVariantNumeric: "tabular-nums",
          whiteSpace: "nowrap",
          fontWeight: 800,
          fontSize: "12px",
          textAlign: "right",
        }}
        data-testid="pi-gap-pill"
      >
        {gapText(row.gap_pct)}
      </span>
      <span
        title={`${row.store} · ${lkr(row.their_price)} vs ours ${lkr(row.our_price)}`}
        style={{ gridColumn: 2, fontSize: "11px", color: "var(--text-muted)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
      >
        {row.store} · {lkr(row.their_price)} vs ours {lkr(row.our_price)}
      </span>
    </div>
  );
}

/** Icon and colour for an event, read from its label so no payload change is needed. */
function changeLook(label) {
  const text = String(label || "").toLowerCase();
  if (/sold out|out of stock/.test(text)) return { Icon: PackageX, colour: "#fcd34d" };
  if (/back in stock|restock/.test(text)) return { Icon: PackageCheck, colour: "#67e8f9" };
  if (/remov/.test(text)) return { Icon: Trash2, colour: "#cbd5e1" };
  if (/new product/.test(text)) return { Icon: Sparkles, colour: "#c4b5fd" };
  if (/increase|rise|ended/.test(text)) return { Icon: TrendingUp, colour: GOOD };
  return { Icon: TrendingDown, colour: BAD };
}

function ChangeRow({ row }) {
  const { Icon, colour } = changeLook(row.change);
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "28px minmax(0, 1fr)",
        columnGap: "10px",
        alignItems: "center",
        padding: "7px 8px",
        borderRadius: "10px",
        background: "rgba(255,255,255,0.03)",
        border: "1px solid var(--border-subtle)",
        minWidth: 0,
      }}
    >
      <span
        aria-hidden="true"
        style={{ width: "28px", height: "28px", borderRadius: "8px", display: "inline-flex", alignItems: "center", justifyContent: "center", background: "rgba(255,255,255,0.05)" }}
      >
        <Icon size={14} color={colour} />
      </span>
      <div style={{ minWidth: 0, display: "grid", gap: "1px" }}>
        <span title={row.product} style={{ color: "#fff", fontSize: "12px", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {row.product}
        </span>
        <span style={{ fontSize: "11px", color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {row.store} · <span style={{ color: colour }}>{row.change}</span>
          {row.at ? ` · ${row.at}` : ""}
        </span>
      </div>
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

/** A proportional bar: green is in stock, the dim remainder is out of stock. */
function StockBar({ inStock, total, widthPct }) {
  const share = total > 0 ? Math.min(100, (inStock / total) * 100) : 0;
  return (
    <div aria-hidden="true" style={{ height: "6px", width: `${Math.max(6, widthPct)}%`, borderRadius: "999px", background: "rgba(255,255,255,0.09)", overflow: "hidden" }}>
      <div style={{ height: "100%", width: `${share}%`, background: "linear-gradient(90deg, rgba(110,231,183,0.65), rgba(110,231,183,0.95))" }} />
    </div>
  );
}

function BrandRow({ brand, open, onToggle }) {
  const first = brand.our_rank === 1;
  const rankChip = brand.our_rank ? `#${brand.our_rank}` : "–";
  const rank = brand.our_rank ? `we are #${brand.our_rank} of ${brand.stores_carrying}` : "not carried";
  const biggest = Math.max(1, ...brand.stores.map((store) => store.total || store.in_stock + store.out_of_stock || 0));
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
              color: first ? "#a5f3fc" : "var(--text-secondary)",
              background: first ? "rgba(6,182,212,0.16)" : "rgba(255,255,255,0.06)",
              border: `1px solid ${first ? "rgba(6,182,212,0.40)" : "transparent"}`,
            }}
          >
            {rankChip}
          </span>
          <span style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{brand.brand}</span>
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", color: "var(--text-secondary)", fontSize: "11px", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
          {rank} · {brand.our_products} of ours
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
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
                <span style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                  {store.in_stock} in stock · {store.out_of_stock} out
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
            gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, max(360px, calc(50% - 8px))), 1fr))",
            gridAutoRows: "1fr",
            gap: "16px",
          }}
        >
          <Card tone={TONE.gaps}>
            <BlockTitle
              icon={TrendingDown}
              title="Biggest gaps"
              hint="Verified in-stock pairs"
              tone={TONE.gaps}
              count={gaps.length}
            />
            {gaps.length === 0 ? (
              <Empty>No verified gaps yet.</Empty>
            ) : (
              <div style={{ display: "grid", gap: "8px" }}>
                {gaps.map((row, index) => (
                  <GapRow key={`${row.product}-${row.store}`} row={row} rank={index + 1} />
                ))}
              </div>
            )}
            <CardFooter href="/product-intel?tab=prices" label="All price gaps" tone={TONE.gaps} />
          </Card>

          <Card tone={TONE.changes}>
            <BlockTitle
              icon={ArrowUpRight}
              title="Latest changes"
              hint="Price and stock events"
              tone={TONE.changes}
              count={changes.length}
            />
            {changes.length === 0 ? (
              <Empty>No recorded changes yet.</Empty>
            ) : (
              <div style={{ display: "grid", gap: "8px" }}>
                {changes.map((row, index) => (
                  <ChangeRow key={`${row.product}-${index}`} row={row} />
                ))}
              </div>
            )}
            <CardFooter href="/product-intel?tab=changes" label="All changes" tone={TONE.changes} />
          </Card>

          <Card tone={TONE.brands}>
            <BlockTitle icon={Store} title="Competitor brand ranking" hint="Priority brands" tone={TONE.brands} />
            {brands.length === 0 ? (
              <Empty>No priority-brand matches yet.</Empty>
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
            <CardFooter href="/product-intel?tab=brands" label="Brand presence" tone={TONE.brands} />
          </Card>

          <Card tone={TONE.stores}>
            <BlockTitle icon={TrendingDown} title="Price gap by store" hint="Median gap, around parity" tone={TONE.stores} />
            {storeGaps.length === 0 ? (
              <Empty>Not enough verified pairs per store yet.</Empty>
            ) : (
              <div style={{ display: "grid", gap: "11px" }}>
                {storeGaps.map((row) => {
                  const cheaper = row.median_gap_pct < 0;
                  return (
                    <div key={row.store} style={{ display: "grid", gap: "4px", minWidth: 0 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", gap: "8px", minWidth: 0 }}>
                        <span style={{ color: "#fff", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
                          {row.store}
                          {row.partial_scan ? " · partial scan" : ""}
                        </span>
                        <span style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", flexShrink: 0 }}>
                          <span style={{ color: cheaper ? BAD : GOOD, fontWeight: 800 }}>{gapText(row.median_gap_pct)}</span>
                          <span style={{ color: "var(--text-muted)" }}> · n={row.samples}</span>
                        </span>
                      </div>
                      <DivergingBar pct={row.median_gap_pct} max={maxGap} />
                    </div>
                  );
                })}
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
            <CardFooter href="/product-intel?tab=prices" label="Price comparison" tone={TONE.stores} />
          </Card>
        </div>
      ) : null}
    </section>
  );
}
