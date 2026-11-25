"use client";

import { statusTone } from "@/lib/productIntel/format.js";
import { STORE_STATUS, SCOPE_LABELS } from "@/lib/productIntel/constants.js";

export default function StoreChip({ store, onClick }) {
  const latest = store?.latest || store?.health?.last_scan || null;
  const status = latest?.status || "not_checked";
  const tone = statusTone(status);
  return (
    <button
      type="button"
      onClick={onClick}
      title={`${store.domain} · ${STORE_STATUS[status] || status}`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 7,
        padding: "5px 9px",
        borderRadius: 999,
        border: tone.border,
        background: tone.background,
        color: tone.color,
        fontSize: 11,
        fontWeight: 700,
        cursor: onClick ? "pointer" : "default",
      }}
    >
      <span
        aria-hidden="true"
        style={{ width: 7, height: 7, borderRadius: 999, background: tone.color, flex: "0 0 7px" }}
      />
      <span>{store.domain}</span>
      <span style={{ opacity: 0.8 }}>
        {STORE_STATUS[status] || "Not checked"}
        {latest?.scope ? ` · ${SCOPE_LABELS[latest.scope] || latest.scope}` : ""}
      </span>
    </button>
  );
}
