"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle } from "lucide-react";

const AREAS = [
  ["posts", "Posts and reels"],
  ["ads", "Ads"],
  ["account_snapshots", "Account snapshots"],
  ["kpi_metrics", "KPI figures"],
  ["stores", "Product Intel stores"],
  ["store_offers", "Product Intel store products"],
];

function formatCount(value) {
  if (value === null || value === undefined) return "unknown";
  return Number(value).toLocaleString("en-US");
}

/**
 * Confirmation before a competitor is deleted FOREVER. It lists what will be removed
 * (read from /api/settings/competitors/:id/impact) and always ends in exactly one of:
 * the list, "nothing saved yet", or an error that still lets the person decide.
 */
export default function CompetitorDeleteDialog({ target, onCancel, onConfirm, busy = false }) {
  const [state, setState] = useState({ status: "loading", data: null, error: null });
  const id = target?.row?.id;

  useEffect(() => {
    if (!target) return undefined;
    let cancelled = false;
    setState({ status: "loading", data: null, error: null });
    (async () => {
      try {
        const response = await fetch(`/api/settings/competitors/${encodeURIComponent(id)}/impact`, { cache: "no-store" });
        if (cancelled) return;
        if (response.status === 404) {
          setState({ status: "unsaved", data: null, error: null });
          return;
        }
        const json = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(json.error || "Could not load what will be deleted");
        setState({ status: "ready", data: json, error: null });
      } catch (err) {
        if (!cancelled) setState({ status: "error", data: null, error: err.message });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [target, id]);

  useEffect(() => {
    if (!target) return undefined;
    const onKey = (event) => {
      if (event.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [target, busy, onCancel]);

  if (!target || typeof document === "undefined") return null;
  const name = target.row?.name || "this competitor";
  const rows = state.data
    ? AREAS.filter(([key]) => state.data.counts?.[key] === null || Number(state.data.counts?.[key] || 0) > 0)
    : [];

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="competitor-delete-title"
      data-testid="competitor-delete-dialog"
      style={{ position: "fixed", inset: 0, zIndex: 10000, background: "rgba(0,0,0,0.65)", display: "flex", alignItems: "center", justifyContent: "center", padding: "20px" }}
    >
      <div className="glass-panel" style={{ maxWidth: "480px", width: "100%", maxHeight: "90vh", overflowY: "auto", padding: "24px", background: "#12121a" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "10px" }}>
          <AlertTriangle size={20} color="#ef4444" />
          <h3 id="competitor-delete-title" style={{ fontSize: "16px", fontWeight: 800, overflowWrap: "anywhere" }}>
            Delete {name} forever?
          </h3>
        </div>
        <p style={{ fontSize: "13px", color: "var(--text-secondary)", lineHeight: 1.55 }}>
          This permanently removes the competitor and all of its data everywhere in the app. It cannot be undone.
          To keep the data and only hide it, switch the competitor off instead.
        </p>

        <div data-testid="competitor-delete-impact" aria-live="polite" style={{ marginTop: "14px", padding: "12px", borderRadius: "8px", border: "1px solid var(--border-subtle)", background: "rgba(255,255,255,0.03)", fontSize: "12px" }}>
          {state.status === "loading" && <span style={{ color: "var(--text-muted)" }}>Checking what will be deleted…</span>}
          {state.status === "unsaved" && <span style={{ color: "var(--text-secondary)" }}>Nothing is saved for this competitor yet, so only the row is removed.</span>}
          {state.status === "error" && (
            <span style={{ color: "#f59e0b" }}>
              Could not list what will be deleted ({state.error}). You can still delete; everything of this competitor will be removed.
            </span>
          )}
          {state.status === "ready" && rows.length === 0 && (
            <span style={{ color: "var(--text-secondary)" }}>No stored posts, ads or store data were found. Only the competitor itself is removed.</span>
          )}
          {state.status === "ready" && rows.length > 0 && (
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "6px" }}>
              {rows.map(([key, label]) => (
                <li key={key} style={{ display: "flex", justifyContent: "space-between", gap: "12px" }}>
                  <span style={{ color: "var(--text-secondary)" }}>{label}</span>
                  <strong style={{ color: "#fff" }}>{formatCount(state.data.counts[key])}</strong>
                </li>
              ))}
            </ul>
          )}
        </div>
        {state.status === "ready" && (
          <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "8px", lineHeight: 1.5 }}>
            Any check or scan running for this competitor is stopped first.
          </p>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "20px" }}>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            data-testid="competitor-delete-cancel"
            style={{ minHeight: "36px", padding: "8px 14px", borderRadius: "8px", border: "1px solid rgba(154,163,181,0.45)", background: "transparent", color: "var(--text-secondary)", cursor: busy ? "not-allowed" : "pointer", fontSize: "12px", fontWeight: 700 }}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy || state.status === "loading"}
            data-testid="competitor-delete-confirm"
            style={{ minHeight: "36px", padding: "8px 14px", borderRadius: "8px", border: "none", background: "linear-gradient(135deg, #f43f5e, #e11d48)", color: "#fff", cursor: busy ? "wait" : "pointer", fontSize: "12px", fontWeight: 700, opacity: busy || state.status === "loading" ? 0.6 : 1 }}
          >
            {busy ? "Deleting…" : "Delete forever"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
