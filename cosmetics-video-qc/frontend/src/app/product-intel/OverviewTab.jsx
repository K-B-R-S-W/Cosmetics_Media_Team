"use client";

import { useCallback } from "react";

import { getOverview } from "@/lib/productIntel/api.js";
import { formatAge, formatGap, formatLkr, formatNumber, formatPct, eventLabel, reasonLabel } from "@/lib/productIntel/format.js";
import ProductThumb from "./ProductThumb";
import StoreChip from "./StoreChip";
import useCachedResource from "./useCachedResource";

function Card({ label, value, sub, onClick, testId }) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      style={{
        textAlign: "left",
        padding: 14,
        borderRadius: 12,
        border: "1px solid var(--border-subtle)",
        background: "var(--bg-card)",
        color: "var(--text-primary)",
        cursor: onClick ? "pointer" : "default",
        minHeight: 92,
      }}
    >
      <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: 0.7, textTransform: "uppercase", color: "var(--text-muted)" }}>
        {label}
      </div>
      <div style={{ marginTop: 7, fontSize: 26, fontWeight: 800, lineHeight: 1 }}>{value}</div>
      {sub && <div style={{ marginTop: 6, fontSize: 11, color: "var(--text-secondary)", lineHeight: 1.4 }}>{sub}</div>}
    </button>
  );
}

function Section({ title, action, children }) {
  return (
    <section style={{ marginTop: 18, padding: 16, borderRadius: 14, border: "1px solid var(--border-subtle)", background: "var(--bg-card)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 12 }}>
        <h2 style={{ fontSize: 14, fontWeight: 800, color: "#fff" }}>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}
export default function OverviewTab({ onNavigate, onScan, onHowMatching, refreshKey, skeleton }) {
  const loadOverview = useCallback(
    (options = {}) => getOverview({}, options),
    [],
  );
  const { data, loading, error, reload } = useCachedResource(
    `overview#${refreshKey}`,
    loadOverview,
    { initial: null },
  );

  if (loading && !data) {
    return skeleton || <div data-testid="overview-loading" style={{ padding: 24, color: "var(--text-secondary)", fontSize: 13 }}>Loading Product Intel…</div>;
  }
  if (error && !data) {
    return (
      <div role="alert" style={{ marginTop: 16, padding: 14, borderRadius: 10, border: "1px solid rgba(239,68,68,0.4)", background: "rgba(239,68,68,0.10)", color: "#fca5a5", fontSize: 12 }}>
        {error.message}{" "}
        <button type="button" onClick={reload} style={{ border: 0, background: "transparent", color: "#fff", textDecoration: "underline", cursor: "pointer", fontWeight: 800 }}>
          Retry
        </button>
      </div>
    );
  }
  if (!data) return null;
  if (data.kpis?.totals?.all_records === 0) {
    return (
      <div style={{ marginTop: 18, padding: 28, textAlign: "center", borderRadius: 14, border: "1px solid var(--border-subtle)", background: "var(--bg-card)" }} data-testid="overview-empty">
        <h2 style={{ fontSize: 17, fontWeight: 800, color: "#fff" }}>No Product Intel data yet</h2>
        <p style={{ marginTop: 8, fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.6 }}>
          Run the first scan to build a baseline. Coverage, matches and the Review Queue fill in as stores complete.
        </p>
        <button type="button" onClick={onScan} style={{ marginTop: 16, padding: "9px 15px", borderRadius: 9, border: 0, background: "linear-gradient(135deg,#06b6d4,#a855f7)", color: "#fff", fontSize: 12, fontWeight: 800, cursor: "pointer" }}>
          Scan
        </button>
      </div>
    );
  }

  const kpis = data.kpis;
  const totals = kpis.totals;
  const positions = kpis.price_position;
  const verified = data.verification || {};
  return (
    <div data-testid="overview-tab">
      <div
        style={{ marginTop: 14, padding: "10px 12px", borderRadius: 9, border: "1px solid rgba(56,189,248,0.25)", background: "rgba(56,189,248,0.07)", color: "#bae6fd", fontSize: 12, lineHeight: 1.6 }}
        data-testid="overview-verified-basis"
      >
        <strong style={{ color: "#fff" }}>
          Based on {verified.stores_with_verified ?? 0} of {verified.stores_total ?? 0} stores with verified matches.
        </strong>{" "}
        {verified.total ?? 0} verified matches: {verified.barcode ?? 0} barcode,{" "}
        {verified.rule ?? 0} confirmed by rule, {verified.reviewer ?? 0} confirmed by a reviewer.
        Only verified matches count here.
      </div>

      <div style={{ marginTop: 14, display: "flex", gap: 8, flexWrap: "wrap" }}>
        {(data.scan_health || []).map((store) => (
          <StoreChip key={store.store_id} store={store} onClick={() => onNavigate("stores", {})} />
        ))}
      </div>

      <div style={{ marginTop: 16, display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))" }}>
        <Card label="Matching coverage" value={formatPct(kpis.matching_coverage.pct)} sub={`${kpis.matching_coverage.count} of ${kpis.matching_coverage.denominator} eligible`} onClick={() => onNavigate("prices", { status: "matched" })} testId="kpi-coverage" />
        <Card label="Competitor cheaper" value={positions.competitor_cheaper} sub={`of ${positions.denominator} with an available offer`} onClick={() => onNavigate("prices", { position: "competitor_cheaper" })} testId="kpi-cheaper" />
        <Card label="Within tolerance" value={positions.tie} sub={`of ${positions.denominator}`} onClick={() => onNavigate("prices", { position: "tie" })} testId="kpi-tie" />
        <Card label="We’re cheapest" value={positions.we_cheapest} sub={`of ${positions.denominator}`} onClick={() => onNavigate("prices", { position: "we_cheapest" })} testId="kpi-we-cheapest" />
        <Card label="Competitor price index" value={kpis.competitor_price_index ?? "—"} sub={`n = ${positions.denominator}; 100 is parity`} testId="kpi-index" />
        <Card label="Matched, none available" value={totals.matched_none_available} sub="Sub-line under matching coverage" onClick={() => onNavigate("prices", { status: "matched" })} />
        <Card label="No comparable offer" value={totals.no_comparable_offer} sub={`of ${totals.eligible} eligible`} onClick={() => onNavigate("prices", { status: "no_comparable_offer" })} />
        <Card label="Could not verify" value={totals.could_not_verify} sub={`of ${totals.eligible} eligible`} onClick={() => onNavigate("prices", { status: "could_not_verify" })} />
        <Card label="Excluded" value={totals.excluded} sub={`of ${totals.all_records} records`} onClick={() => onNavigate("prices", { status: "excluded" })} />
      </div>

      <Section
        title="Store price position"
        action={<button type="button" onClick={onHowMatching} style={{ border: 0, background: "transparent", color: "#7dd3fc", fontSize: 11, fontWeight: 800, cursor: "pointer", textDecoration: "underline" }}>How matching works</button>}
      >
        <div style={{ fontSize: 11, color: "var(--text-secondary)", marginBottom: 10 }}>
          {(verified.stores || []).length === 0
            ? "No store has a verified match yet."
            : `Verified matches by store: ${(verified.stores || []).map((store) => `${store.domain} ${store.verified}`).join(" · ")}`}
        </div>
        <div style={{ display: "grid", gap: 9 }}>
          {(data.store_bars || []).map((bar) => {
            const total = bar.available || 1;
            return (
              <div key={bar.store_id} className="pi-store-bar" style={{ display: "grid", gridTemplateColumns: "minmax(88px, 120px) 1fr minmax(84px, 150px)", gap: 8, alignItems: "center", fontSize: 11 }}>
                <span style={{ color: "#fff", fontWeight: 700 }}>{bar.domain}</span>
                {bar.no_offers ? (
                  <span style={{ color: "var(--text-muted)" }}>No comparable offers</span>
                ) : (
                  <div
                    title={bar.low_sample ? "Low sample" : undefined}
                    style={{
                      display: "flex",
                      height: 14,
                      borderRadius: 999,
                      overflow: "hidden",
                      background: bar.low_sample ? "repeating-linear-gradient(135deg, rgba(148,163,184,0.10) 0 6px, rgba(148,163,184,0.22) 6px 12px)" : "rgba(148,163,184,0.10)",
                    }}
                  >
                    <span style={{ width: `${(bar.competitor_cheaper * 100) / total}%`, background: "#ef4444" }} />
                    <span style={{ width: `${(bar.tie * 100) / total}%`, background: "#f59e0b" }} />
                    <span style={{ width: `${(bar.we_cheapest * 100) / total}%`, background: "#10b981" }} />
                  </div>
                )}
                <span style={{ color: "var(--text-secondary)", textAlign: "right" }}>
                  {bar.no_offers ? "—" : `${bar.available} offers`}{bar.low_sample ? " · Low sample" : ""}
                </span>
              </div>
            );
          })}
        </div>
      </Section>

      <div style={{ display: "grid", gap: 14, gridTemplateColumns: "repeat(auto-fit,minmax(320px,1fr))" }}>
        <Section title="Biggest gaps" action={<button type="button" onClick={() => onNavigate("prices", { position: "competitor_cheaper" })} style={{ border: 0, background: "transparent", color: "#7dd3fc", fontSize: 11, fontWeight: 800, cursor: "pointer" }}>Open Price Comparison</button>}>
          <div style={{ display: "grid", gap: 8 }}>
            {(data.biggest_gaps || []).length === 0 && <div style={{ fontSize: 12, color: "var(--text-muted)" }}>No competitor-cheaper gaps yet.</div>}
            {(data.biggest_gaps || []).map((row) => (
              <button key={row.id} type="button" onClick={() => onNavigate("prices", { q: row.name })} style={{ display: "flex", gap: 9, alignItems: "center", border: 0, background: "transparent", color: "inherit", textAlign: "left", cursor: "pointer", padding: 0 }}>
                <ProductThumb name={row.name} size={30} />
                <span style={{ minWidth: 0, flex: 1 }}>
                  <span style={{ display: "block", fontSize: 12, color: "#fff", fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.name}</span>
                  <span style={{ display: "block", fontSize: 10, color: "var(--text-muted)" }}>{row.brand} · ours {formatLkr(row.our_price)}</span>
                </span>
                <span style={{ fontSize: 12, color: "#fca5a5", fontWeight: 800 }}>{formatGap(row.difference_lkr, row.gap_pct)}</span>
              </button>
            ))}
          </div>
        </Section>

        <Section title="Latest changes" action={<button type="button" onClick={() => onNavigate("changes", {})} style={{ border: 0, background: "transparent", color: "#7dd3fc", fontSize: 11, fontWeight: 800, cursor: "pointer" }}>Open Price Changes</button>}>
          <div style={{ display: "grid", gap: 8 }}>
            {(data.latest_changes || []).length === 0 && <div style={{ fontSize: 12, color: "var(--text-muted)" }}>A baseline is captured; changes appear after the next Complete scan.</div>}
            {(data.latest_changes || []).map((event) => (
              <div key={event.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12 }}>
                <span style={{ minWidth: 0 }}>
                  <span style={{ color: "#fff", fontWeight: 700 }}>{eventLabel(event.event_type)}</span>
                  <span style={{ color: "var(--text-secondary)" }}> · {event.offer_title || event.offer_id} · {event.store_domain}</span>
                </span>
                <span style={{ color: "var(--text-muted)", whiteSpace: "nowrap" }}>{formatAge(event.observed_at)}</span>
              </div>
            ))}
          </div>
        </Section>
      </div>

      <Section title="Data quality">
        <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", fontSize: 12 }}>
          <div>
            <div style={{ color: "var(--text-muted)", fontWeight: 800, fontSize: 10, textTransform: "uppercase" }}>Excluded by reason</div>
            {(data.data_quality?.excluded_by_reason || []).length === 0 ? <div style={{ marginTop: 5, color: "var(--text-muted)" }}>None</div> : data.data_quality.excluded_by_reason.map((row) => (
              <div key={row.reason} style={{ display: "flex", justifyContent: "space-between", marginTop: 5 }}>
                <span>{reasonLabel(row.reason)}</span><strong>{row.count}</strong>
              </div>
            ))}
          </div>
          <div>
            <div style={{ color: "var(--text-muted)", fontWeight: 800, fontSize: 10, textTransform: "uppercase" }}>Could not verify by cause</div>
            {(data.data_quality?.could_not_verify_by_cause || []).length === 0 ? <div style={{ marginTop: 5, color: "var(--text-muted)" }}>None</div> : data.data_quality.could_not_verify_by_cause.map((row) => (
              <div key={row.cause} style={{ display: "flex", justifyContent: "space-between", marginTop: 5 }}>
                <span>{row.cause.replaceAll("_", " ")}</span><strong>{row.count}</strong>
              </div>
            ))}
          </div>
          <div style={{ display: "grid", gap: 6 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Edition unverified</span><strong>{formatNumber(data.data_quality?.edition_unverified)}</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Stores not Complete</span><strong>{formatNumber(data.data_quality?.stores_not_complete)}</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Stale offers</span><strong>{formatNumber(kpis.stale_offers)}</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Oldest data</span><strong>{kpis.oldest_data_age_days === null ? "—" : `${kpis.oldest_data_age_days}d`}</strong></div>
          </div>
        </div>
      </Section>
    </div>
  );
}
