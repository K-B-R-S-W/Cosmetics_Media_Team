"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

import { useDialogBehaviour } from "@/app/competitors/useDialogBehaviour";
import { getEstimate } from "@/lib/productIntel/api.js";
import { MODE_LABELS, PLATFORM_LABELS, STORE_ROUTE_LABELS } from "@/lib/productIntel/constants.js";
import { formatDuration, formatNumber } from "@/lib/productIntel/format.js";

const button = {
  padding: "8px 12px",
  borderRadius: 8,
  fontSize: 12,
  fontWeight: 800,
  cursor: "pointer",
};

export default function ScanDialog({ open, onClose, onStart }) {
  const { panelRef, onOverlayClick } = useDialogBehaviour(open, onClose);
  const [estimate, setEstimate] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [mode, setMode] = useState("full_catalogue");
  const [scope, setScope] = useState("full_catalogue");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    setLoading(true);
    setError(null);
    getEstimate()
      .then((data) => {
        if (!active) return;
        setEstimate(data);
        setSelected(new Set((data.stores || []).filter((store) => store.is_enabled !== false).map((store) => String(store.id))));
      })
      .catch((failure) => {
        if (active) setError(failure.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open]);

  const stores = estimate?.stores || [];
  const enabled = stores.filter((store) => store.is_enabled !== false);
  const watsans = stores.find((store) => store.domain === "watsans.lk");
  const selectedCount = selected.size;
  const backgroundRows = stores.filter((store) => store.background_job && selected.has(String(store.id)));
  const longSelected = stores.filter((store) => {
    if (!selected.has(String(store.id))) return false;
    const measured = Number(store?.last_scan?.duration_sec || store?.estimate?.duration_sec || 0);
    return measured >= 600;
  });

  const allSelected = useMemo(
    () => enabled.length > 0 && enabled.every((store) => selected.has(String(store.id))),
    [enabled, selected],
  );

  if (!open || typeof document === "undefined") return null;

  function toggle(id) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function start() {
    setBusy(true);
    setError(null);
    try {
      await onStart({ storeIds: [...selected], mode, scope: mode === "tracked" ? "tracked" : scope });
      onClose();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div
      onClick={onOverlayClick}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 210,
        background: "rgba(0,0,0,0.66)",
        backdropFilter: "blur(2px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="product-scan-title"
        tabIndex={-1}
        style={{
          width: "min(860px, 100%)",
          maxHeight: "calc(100vh - 40px)",
          overflowY: "auto",
          background: "rgba(11,14,20,0.99)",
          border: "1px solid var(--border-subtle)",
          borderRadius: 16,
          boxShadow: "0 24px 60px rgba(0,0,0,0.58)",
          padding: 20,
        }}
        data-testid="product-scan-dialog"
      >
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
          <div>
            <h2 id="product-scan-title" style={{ fontSize: 18, fontWeight: 800, color: "#fff" }}>
              Start Product Intel scan
            </h2>
            <p style={{ marginTop: 5, fontSize: 12, color: "var(--text-secondary)" }}>
              Free extraction only. No schedules; nothing starts until you press Start scan.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" style={{ ...button, border: "1px solid var(--border-subtle)", background: "transparent", color: "var(--text-secondary)" }}>
            <X size={14} />
          </button>
        </div>

        <div style={{ marginTop: 16, display: "grid", gap: 12 }}>
          <div>
            <div style={{ fontSize: 10, fontWeight: 800, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.8 }}>
              Scan type
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 7 }}>
              {Object.entries(MODE_LABELS).map(([value, label]) => (
                <label
                  key={value}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 7,
                    padding: "7px 10px",
                    borderRadius: 9,
                    border: mode === value ? "1px solid rgba(56,189,248,0.45)" : "1px solid var(--border-subtle)",
                    background: mode === value ? "rgba(56,189,248,0.12)" : "transparent",
                    color: mode === value ? "#7dd3fc" : "var(--text-secondary)",
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  <input type="radio" name="pi-mode" value={value} checked={mode === value} onChange={() => setMode(value)} />
                  {label}
                </label>
              ))}
            </div>
          </div>

          {mode !== "tracked" && watsans?.brand_scope_available && (
            <div>
              <div style={{ fontSize: 10, fontWeight: 800, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.8 }}>
                Watsons scope
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 7 }}>
                <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  <input type="radio" name="pi-scope" checked={scope === "brand_scoped"} onChange={() => setScope("brand_scoped")} /> Our brands only (default)
                </label>
                <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  <input type="radio" name="pi-scope" checked={scope === "full_catalogue"} onChange={() => setScope("full_catalogue")} /> All brands
                </label>
              </div>
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
              Stores ({selectedCount} selected)
              {estimate?.first_scan && <span style={{ marginLeft: 8, color: "#fcd34d" }}>Estimate from test runs, not yet measured here.</span>}
            </div>
            <button
              type="button"
              onClick={() => setSelected(allSelected ? new Set() : new Set(enabled.map((store) => String(store.id))))}
              style={{ ...button, border: "1px solid var(--border-subtle)", background: "transparent", color: "#7dd3fc" }}
            >
              {allSelected ? "Clear all" : "Select all"}
            </button>
          </div>

          <div style={{ overflowX: "auto", border: "1px solid var(--border-subtle)", borderRadius: 10 }}>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 720 }}>
              <thead>
                <tr style={{ fontSize: 10, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.6 }}>
                  <th style={{ padding: "9px 8px", textAlign: "left" }}>Use</th>
                  <th style={{ padding: "9px 8px", textAlign: "left" }}>Store</th>
                  <th style={{ padding: "9px 8px", textAlign: "left" }}>Route</th>
                  <th style={{ padding: "9px 8px", textAlign: "right" }}>Est. duration</th>
                  <th style={{ padding: "9px 8px", textAlign: "right" }}>Max records</th>
                  <th style={{ padding: "9px 8px", textAlign: "right" }}>Cost</th>
                </tr>
              </thead>
              <tbody>
                {loading && (
                  <tr><td colSpan={6} style={{ padding: 18, textAlign: "center", color: "var(--text-secondary)", fontSize: 12 }}>Loading estimates…</td></tr>
                )}
                {!loading && stores.map((store) => {
                  const id = String(store.id);
                  return (
                    <tr key={id} style={{ borderTop: "1px solid var(--border-subtle)", fontSize: 12 }}>
                      <td style={{ padding: "8px" }}>
                        <input type="checkbox" checked={selected.has(id)} onChange={() => toggle(id)} aria-label={`Select ${store.domain}`} />
                      </td>
                      <td style={{ padding: "8px" }}>
                        <div style={{ color: "#fff", fontWeight: 700 }}>{store.domain}</div>
                        <div style={{ color: "var(--text-muted)", fontSize: 11 }}>
                          {store.is_own ? "Our store · " : ""}{PLATFORM_LABELS[store.platform] || store.platform}
                        </div>
                      </td>
                      <td style={{ padding: "8px", color: "var(--text-secondary)" }}>
                        {STORE_ROUTE_LABELS[store.extraction_route] || store.extraction_route}
                      </td>
                      <td style={{ padding: "8px", textAlign: "right", color: "var(--text-secondary)" }}>
                        {formatDuration(store.estimate?.duration_sec)}
                      </td>
                      <td style={{ padding: "8px", textAlign: "right", color: "var(--text-secondary)" }}>
                        {store.estimate?.max_records ? formatNumber(store.estimate.max_records) : "—"}
                      </td>
                      <td style={{ padding: "8px", textAlign: "right", color: "#6ee7b7" }}>US$0.00</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", fontSize: 12, color: "var(--text-secondary)" }}>
            <span>Cost US$0.00, free extraction. Hard cap US$0.00; Apify fallback is off.</span>
            <span>{mode === "tracked" ? "Tracked refresh reads known tracked URLs." : "Full catalogue discovery is the only mode that can detect removals."}</span>
          </div>
          {longSelected.length > 0 && (
            <div role="note" style={{ fontSize: 12, color: "#fcd34d", padding: "8px 10px", borderRadius: 8, border: "1px solid rgba(245,158,11,0.35)", background: "rgba(245,158,11,0.08)" }}>
              This is a long scan: {longSelected.map((store) => `${store.domain} (${formatDuration(Number(store.last_scan?.duration_sec || store.estimate?.duration_sec || 0))})`).join(", ")}. The last full scan took over 10 minutes.
            </div>
          )}
          {backgroundRows.length > 0 && (
            <div style={{ fontSize: 12, color: "#fcd34d" }}>
              {backgroundRows.map((store) => store.domain).join(", ")} run in the background; you can close this window.
            </div>
          )}
          {error && <div role="alert" style={{ fontSize: 12, color: "#fca5a5" }}>{error}</div>}
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 20 }}>
          <button type="button" onClick={onClose} style={{ ...button, border: "1px solid var(--border-subtle)", background: "transparent", color: "var(--text-secondary)" }}>
            Cancel
          </button>
          <button
            type="button"
            onClick={start}
            disabled={busy || selectedCount === 0}
            data-testid="product-scan-start"
            style={{
              ...button,
              border: "none",
              background: busy || selectedCount === 0 ? "rgba(255,255,255,0.06)" : "linear-gradient(135deg,#0284c7,#0369a1)",
              color: busy || selectedCount === 0 ? "var(--text-muted)" : "#fff",
              cursor: busy || selectedCount === 0 ? "not-allowed" : "pointer",
            }}
          >
            {busy ? "Starting…" : `Start scan (${selectedCount} stores)`}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
