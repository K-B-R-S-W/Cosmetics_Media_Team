"use client";

import { useEffect, useState } from "react";

import { RefreshCw } from "lucide-react";

/**
 * "updated 12m ago" plus a small icon refresh.
 *
 * This is a supporting control beside the status line, so it is an icon with an
 * accessible label rather than a second text button competing with Scan. It
 * never hides visible data and never uses an underline.
 */
export default function RefreshIndicator({ at, onRefresh, busy = false }) {
  const [now, setNow] = useState(() => Date.now());
  const [spinning, setSpinning] = useState(false);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!spinning) return undefined;
    const timer = setTimeout(() => setSpinning(false), 700);
    return () => clearTimeout(timer);
  }, [spinning]);

  const seconds = at ? Math.max(0, Math.round((now - at) / 1000)) : null;
  const label =
    seconds === null
      ? "not loaded yet"
      : seconds < 5
        ? "updated just now"
        : seconds < 60
          ? `updated ${seconds}s ago`
          : `updated ${Math.round(seconds / 60)}m ago`;

  function handleClick() {
    if (busy) return;
    setSpinning(true);
    onRefresh?.();
  }

  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, whiteSpace: "nowrap" }}>
      {/* A literal U+00B7 middle dot, replacing a double-encoded sequence that a
          bad encoding pass had left here. */}
      <span aria-hidden="true">·</span>
      <span data-testid="refresh-age">{label}</span>
      <button
        type="button"
        onClick={handleClick}
        disabled={busy}
        aria-label="Refresh Product Intel data"
        title="Refresh"
        data-testid="refresh-now"
        className="pi-icon-button"
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: 22,
          height: 22,
          border: "1px solid var(--border-subtle)",
          background: "transparent",
          color: busy ? "var(--text-muted)" : "var(--accent)",
          borderRadius: 999,
          cursor: busy ? "not-allowed" : "pointer",
          padding: 0,
        }}
      >
        <RefreshCw
          size={12}
          style={{
            animation: busy || spinning ? "pi-spin 0.7s linear infinite" : undefined,
          }}
        />
      </button>
    </span>
  );
}
