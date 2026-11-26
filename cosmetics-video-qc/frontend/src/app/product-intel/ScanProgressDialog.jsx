"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

import { useDialogBehaviour } from "@/app/competitors/useDialogBehaviour";
import { getScan, stopScan } from "@/lib/productIntel/api.js";
import { MODE_LABELS, SCOPE_LABELS, STORE_STATUS } from "@/lib/productIntel/constants.js";
import { formatDateTime, formatDuration, formatNumber, statusTone } from "@/lib/productIntel/format.js";
import { progressPercent, scanIsActive, scanTotals, summariseScan } from "@/lib/productIntel/scanPlan.js";
import StopProductScanDialog from "./StopProductScanDialog";

const button = {
  padding: "8px 12px",
  borderRadius: 8,
  fontSize: 12,
  fontWeight: 800,
  cursor: "pointer",
};

export default function ScanProgressDialog({ open, scanId, wake, onClose, onComplete }) {
  const { panelRef, onOverlayClick } = useDialogBehaviour(open, onClose);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [stopOpen, setStopOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState(null);
  const notified = useRef(false);

  const refresh = useCallback(async () => {
    if (!scanId) return null;
    try {
      const data = await getScan(scanId);
      setProgress(data);
      setError(null);
      return data;
    } catch (failure) {
      setError(failure.message);
      return null;
    }
  }, [scanId]);

  useEffect(() => {
    if (!open || !scanId) return undefined;
    notified.current = false;
    let active = true;
    let timer = null;
    const tick = async () => {
      const data = await refresh();
      if (!active) return;
      const stillActive = data ? scanIsActive(data.scan, data.stores) : false;
      if (data && !stillActive && !notified.current) {
        notified.current = true;
        onComplete?.(data);
      }
      if (stillActive) timer = setTimeout(tick, 4000);
    };
    tick();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [open, scanId, refresh, onComplete]);

  if (!open || typeof document === "undefined") return null;

  const scan = progress?.scan;
  const stores = progress?.stores || [];
  const totals = scanTotals(stores);
  const summary = summariseScan(scan, stores);
  const active = scanIsActive(scan, stores);
  const percent = progressPercent(stores);

  async function confirmStop() {
    setStopping(true);
    setStopError(null);
    try {
      await stopScan(scanId);
      await refresh();
      setStopOpen(false);
    } catch (failure) {
      setStopError(failure.message);
    } finally {
      setStopping(false);
    }
  }

  return createPortal(
    <>
      <div
        onClick={onOverlayClick}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 230,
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
          aria-labelledby="product-scan-progress-title"
          tabIndex={-1}
          style={{
            width: "min(760px, 100%)",
            maxHeight: "calc(100vh - 48px)",
            overflowY: "auto",
            background: "rgba(11,14,20,0.99)",
            border: "1px solid var(--border-subtle)",
            borderRadius: 16,
            boxShadow: "0 24px 60px rgba(0,0,0,0.58)",
            padding: 20,
          }}
          data-testid="product-scan-progress"
        >
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
            <div>
              <h2 id="product-scan-progress-title" style={{ fontSize: 18, fontWeight: 800, color: "#fff" }}>
                Product Intel scan
              </h2>
              <p style={{ marginTop: 5, fontSize: 12, color: "var(--text-secondary)" }}>
                {scan ? `${MODE_LABELS[scan.mode] || scan.mode} · ${SCOPE_LABELS[scan.scope] || scan.scope}` : "Loading…"}
                {scan?.created_at ? ` · started ${formatDateTime(scan.created_at)}` : ""}
              </p>
            </div>
            <button type="button" onClick={onClose} aria-label="Close" style={{ ...button, border: "1px solid var(--border-subtle)", background: "transparent", color: "var(--text-secondary)" }}>
              <X size={14} />
            </button>
          </div>

          <div style={{ marginTop: 14, padding: 12, borderRadius: 10, background: "rgba(148,163,184,0.08)", border: "1px solid var(--border-subtle)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 12, color: "var(--text-secondary)" }}>
              <span>
                {totals.finished} of {totals.total} stores finished
              </span>
              <span>{percent}%</span>
            </div>
            <div style={{ marginTop: 8, height: 8, borderRadius: 999, background: "rgba(255,255,255,0.06)", overflow: "hidden" }}>
              <div style={{ width: `${percent}%`, height: "100%", background: "linear-gradient(90deg,#06b6d4,#a855f7)" }} />
            </div>
            <div style={{ marginTop: 9, fontSize: 12, color: summary.tone === "red" ? "#fca5a5" : summary.tone === "green" ? "#6ee7b7" : "var(--text-secondary)" }}>
              {summary.text}
            </div>
          </div>

          {scan?.status === "queued" && wake?.enabled === false && (
            <div style={{ marginTop: 10, padding: "9px 11px", borderRadius: 9, background: "rgba(245,158,11,0.10)", border: "1px solid rgba(245,158,11,0.3)", color: "#fcd34d", fontSize: 12 }}>
              Queued — waiting for a Product Intel worker. Automatic start-up is off, so this scan
            will not begin until a worker is running. Nothing is lost; it stays queued until then.
            </div>
          )}

          <div style={{ marginTop: 12, overflowX: "auto", border: "1px solid var(--border-subtle)", borderRadius: 10 }}>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 640 }}>
              <thead>
                <tr style={{ fontSize: 10, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.6 }}>
                  <th style={{ padding: "8px", textAlign: "left" }}>Store</th>
                  <th style={{ padding: "8px", textAlign: "left" }}>Status</th>
                  <th style={{ padding: "8px", textAlign: "right" }}>Records</th>
                  <th style={{ padding: "8px", textAlign: "right" }}>Duration</th>
                  <th style={{ padding: "8px", textAlign: "left" }}>Errors</th>
                </tr>
              </thead>
              <tbody>
                {stores.map((store) => {
                  const tone = statusTone(store.status);
                  return (
                    <tr key={store.id} style={{ borderTop: "1px solid var(--border-subtle)", fontSize: 12 }}>
                      <td style={{ padding: "8px", color: "#fff", fontWeight: 700 }}>{store.domain}</td>
                      <td style={{ padding: "8px" }}>
                        <span style={{ ...tone, padding: "2px 7px", borderRadius: 999, fontSize: 10, fontWeight: 800 }}>
                          {STORE_STATUS[store.status] || store.status}
                        </span>
                        <div style={{ color: "var(--text-muted)", fontSize: 10, marginTop: 2 }}>
                          {SCOPE_LABELS[store.scope] || store.scope}
                        </div>
                      </td>
                      <td style={{ padding: "8px", textAlign: "right", color: "var(--text-secondary)" }}>
                        {formatNumber(store.records_read || 0)}
                      </td>
                      <td style={{ padding: "8px", textAlign: "right", color: "var(--text-secondary)" }}>
                        {formatDuration(store.duration_sec)}
                      </td>
                      <td style={{ padding: "8px", color: store.errors?.length ? "#fca5a5" : "var(--text-muted)" }}>
                        {store.error_class || (store.errors?.length ? `${store.errors.length} error(s)` : "—")}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {error && <div role="alert" style={{ marginTop: 10, fontSize: 12, color: "#fca5a5" }}>{error}</div>}

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginTop: 18, flexWrap: "wrap" }}>
            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
              Closing leaves the worker running. Results appear as each store finishes.
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                onClick={() => setStopOpen(true)}
                disabled={!active}
                style={{
                  ...button,
                  border: "1px solid rgba(245,158,11,0.4)",
                  background: "rgba(245,158,11,0.10)",
                  color: active ? "#fcd34d" : "var(--text-muted)",
                  cursor: active ? "pointer" : "not-allowed",
                }}
              >
                Stop
              </button>
              <button type="button" onClick={onClose} style={{ ...button, border: "1px solid var(--border-subtle)", background: "transparent", color: "var(--text-secondary)" }}>
                {active ? "Close" : "Done"}
              </button>
            </div>
          </div>
        </div>
      </div>
      <StopProductScanDialog
        open={stopOpen}
        busy={stopping}
        error={stopError}
        onCancel={() => setStopOpen(false)}
        onConfirm={confirmStop}
      />
    </>,
    document.body,
  );
}
