"use client";

import { useState } from "react";
import { X } from "lucide-react";

import {
  dismissNotice,
  isNoticeDismissed,
} from "@/lib/productIntel/noticeDismissal.js";

/**
 * CHECKPOINT 14 D14.4a — a Product Intel notice that can be closed.
 *
 * The pattern is the Competitor Intel DismissibleNotice COPIED into this scope,
 * not imported from it: the owner's rule is that Competitor Intel files are never
 * edited, and Product Intel never imports across from them. The difference is the
 * storage: this one uses localStorage and keys the dismissal by a short hash of the
 * content, so it stays closed until the content itself changes.
 *
 * `content` is the exact text the hash is taken over. Pass the same string the
 * reader sees (the store list and threshold), so any change to either re-opens it.
 */
export default function ProductIntelNotice({
  kind,
  content,
  children,
  tone = "info",
  testId = undefined,
}) {
  const storage = typeof window === "undefined" ? null : window.localStorage;
  const [closed, setClosed] = useState(() => isNoticeDismissed(storage, kind, content));

  if (!children || closed) return null;

  const palette =
    tone === "error"
      ? { background: "rgba(239,68,68,0.12)", border: "1px solid rgba(239,68,68,0.40)", color: "#fca5a5" }
      : tone === "warn"
        ? { background: "rgba(245,158,11,0.10)", border: "1px solid rgba(245,158,11,0.35)", color: "#fcd34d" }
        : { background: "rgba(56,189,248,0.10)", border: "1px solid rgba(56,189,248,0.35)", color: "#7dd3fc" };

  return (
    <div
      data-testid={testId}
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: "8px",
        padding: "9px 8px 9px 12px",
        borderRadius: "8px",
        fontSize: "12px",
        ...palette,
      }}
    >
      <div style={{ flex: 1, minWidth: 0, paddingTop: "1px" }}>{children}</div>
      <button
        type="button"
        onClick={() => {
          setClosed(true);
          dismissNotice(storage, kind, content);
        }}
        aria-label="Dismiss"
        title="Dismiss"
        style={{
          flex: "0 0 auto",
          display: "grid",
          placeItems: "center",
          width: "22px",
          height: "22px",
          borderRadius: "6px",
          cursor: "pointer",
          background: "transparent",
          border: "1px solid transparent",
          color: "inherit",
          opacity: 0.85,
          padding: 0,
        }}
      >
        <X size={13} />
      </button>
    </div>
  );
}
