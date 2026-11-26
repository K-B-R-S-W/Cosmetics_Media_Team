"use client";

import { useEffect, useState } from "react";

/** "updated 12s ago" plus a manual refresh. It never hides visible data. */
export default function RefreshIndicator({ at, onRefresh, busy = false }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);

  const seconds = at ? Math.max(0, Math.round((now - at) / 1000)) : null;
  const label =
    seconds === null
      ? "not loaded yet"
      : seconds < 5
        ? "updated just now"
        : seconds < 60
          ? `updated ${seconds}s ago`
          : `updated ${Math.round(seconds / 60)}m ago`;

  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 10, color: "var(--text-muted)" }}>
      <span data-testid="refresh-age">{label}</span>
      <button
        type="button"
        onClick={onRefresh}
        disabled={busy}
        aria-label="Refresh Product Intel data"
        data-testid="refresh-now"
        style={{
          border: "1px solid var(--border-subtle)",
          background: "transparent",
          color: busy ? "var(--text-muted)" : "#7dd3fc",
          borderRadius: 7,
          padding: "3px 7px",
          fontSize: 10,
          fontWeight: 800,
          cursor: busy ? "not-allowed" : "pointer",
        }}
      >
        {busy ? "Refreshing…" : "Refresh"}
      </button>
    </div>
  );
}
