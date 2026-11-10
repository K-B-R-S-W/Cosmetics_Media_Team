"use client";

import { useCallback, useEffect, useState } from "react";
import { X } from "lucide-react";

import { isDismissed, writeDismissed } from "@/lib/bannerDismissal";

/**
 * P9 STEP 2 — a result banner that can be closed.
 *
 * A scan/check result used to stay on screen forever. This keeps the banner but adds an
 * X (aria-label "Dismiss") and remembers the dismissal for `kind` while the page stays
 * open, INCLUDING after a reload in the same session (sessionStorage), so it comes back
 * only when a new result produces a new `dismissKey` (the run id or timestamp).
 */
export default function DismissibleNotice({
  kind,
  dismissKey,
  children,
  error = false,
  style = {},
  dismissLabel = "Dismiss",
  testId,
}) {
  const storage = typeof window === "undefined" ? null : window.sessionStorage;
  // Start hidden only for a banner the user already closed for THIS result.
  const [closed, setClosed] = useState(() => isDismissed(storage, kind, dismissKey));

  // A new result (new run id / timestamp) re-opens the banner.
  useEffect(() => {
    setClosed(isDismissed(storage, kind, dismissKey));
  }, [storage, kind, dismissKey]);

  const dismiss = useCallback(() => {
    setClosed(true);
    writeDismissed(storage, kind, dismissKey);
  }, [storage, kind, dismissKey]);

  if (!children || closed) return null;

  return (
    <div
      data-testid={testId}
      style={{
        display: "flex", alignItems: "flex-start", gap: "8px",
        marginBottom: "14px", padding: "9px 8px 9px 12px", borderRadius: "8px", fontSize: "12px",
        background: error ? "rgba(239,68,68,0.12)" : "rgba(56,189,248,0.10)",
        border: `1px solid ${error ? "rgba(239,68,68,0.4)" : "rgba(56,189,248,0.35)"}`,
        color: error ? "#fca5a5" : "#7dd3fc",
        ...style,
      }}
    >
      <div style={{ flex: 1, minWidth: 0, paddingTop: "1px" }}>{children}</div>
      <button
        type="button"
        onClick={dismiss}
        aria-label={dismissLabel}
        title={dismissLabel}
        style={{
          flex: "0 0 auto", display: "grid", placeItems: "center",
          width: "22px", height: "22px", borderRadius: "6px", cursor: "pointer",
          background: "transparent", border: "1px solid transparent",
          color: "inherit", opacity: 0.85,
        }}
      >
        <X size={13} />
      </button>
    </div>
  );
}
