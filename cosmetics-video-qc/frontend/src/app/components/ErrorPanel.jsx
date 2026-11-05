"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, LayoutDashboard, RotateCcw } from "lucide-react";

/**
 * The calm panel every App Router error boundary renders (P4.1 guards).
 *
 * The real error is logged with console.error (the frontend has no other logging path;
 * the backend keeps usage_events) and the user only sees a neutral message, the error
 * digest Next attaches in production, a Retry button that calls `reset()` and a way
 * back to the dashboard. A render error must never leave a blank page.
 */
export default function ErrorPanel({ error, reset, scope = "this page" }) {
  useEffect(() => {
    console.error(`[error-boundary] ${scope} failed:`, error);
  }, [error, scope]);

  const digest = error && typeof error === "object" ? error.digest : null;

  return (
    <div
      role="alert"
      style={{
        minHeight: "60vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "32px 20px",
      }}
    >
      <div
        className="glass-panel"
        style={{
          width: "min(520px, 100%)",
          padding: "28px",
          textAlign: "center",
          background: "rgba(11, 14, 20, 0.96)",
          border: "1px solid var(--border-subtle)",
          borderRadius: "14px",
        }}
      >
        <AlertTriangle size={34} color="#fbbf24" style={{ margin: "0 auto 12px" }} />
        <h1 style={{ fontSize: "18px", fontWeight: "800", color: "#fff" }}>
          Something went wrong on this page
        </h1>
        <p style={{ fontSize: "13px", color: "var(--text-secondary)", marginTop: "8px", lineHeight: 1.6 }}>
          The rest of the app is still running. Retry this page, or go back to the dashboard.
        </p>
        {digest && (
          <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "8px" }}>
            Reference: {digest}
          </p>
        )}
        <div style={{ display: "flex", gap: "10px", justifyContent: "center", marginTop: "20px", flexWrap: "wrap" }}>
          <button
            type="button"
            onClick={() => reset?.()}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              padding: "9px 16px",
              borderRadius: "10px",
              border: "none",
              background: "linear-gradient(135deg, #0284c7, #0369a1)",
              color: "#fff",
              fontSize: "12px",
              fontWeight: "700",
              cursor: "pointer",
            }}
          >
            <RotateCcw size={14} /> Retry
          </button>
          <Link
            href="/"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              padding: "9px 16px",
              borderRadius: "10px",
              border: "1px solid var(--border-subtle)",
              background: "rgba(255,255,255,0.05)",
              color: "#fff",
              fontSize: "12px",
              fontWeight: "700",
              textDecoration: "none",
            }}
          >
            <LayoutDashboard size={14} /> Back to dashboard
          </Link>
        </div>
      </div>
    </div>
  );
}
