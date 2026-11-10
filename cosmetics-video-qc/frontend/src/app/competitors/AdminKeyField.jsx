"use client";

import { useState } from "react";
import { KeyRound, Lock } from "lucide-react";

/**
 * P17 — the admin key box on the Social KPI tab.
 *
 * The password input lives in local state and the confirmed key is handed to the parent
 * (React state only). It is never persisted in localStorage, cookies or the URL, and it is
 * only attached to the write requests (targets, CSV import).
 */
export default function AdminKeyField({ unlocked = false, onUnlock, onLock }) {
  const [value, setValue] = useState("");
  const [emptyHint, setEmptyHint] = useState(false);

  const unlock = () => {
    const key = value.trim();
    if (!key) {
      setEmptyHint(true);
      return;
    }
    setEmptyHint(false);
    setValue("");
    onUnlock?.(key);
  };

  return (
    <div
      data-testid="admin-key-field"
      style={{
        display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap",
        padding: "6px 9px", borderRadius: "8px",
        background: unlocked ? "rgba(52,211,153,0.08)" : "rgba(255,255,255,0.03)",
        border: `1px solid ${unlocked ? "rgba(52,211,153,0.35)" : "var(--border-subtle)"}`,
      }}
    >
      <KeyRound size={12} color={unlocked ? "#6ee7b7" : "var(--text-muted)"} />
      <span style={{ fontSize: "10px", fontWeight: "700", color: "var(--text-muted)", whiteSpace: "nowrap" }}>Admin key</span>
      {unlocked ? (
        <>
          <span data-testid="admin-key-unlocked" style={{ fontSize: "10px", fontWeight: "700", color: "#6ee7b7" }}>
            Editing unlocked
          </span>
          <button
            type="button"
            data-testid="admin-key-lock"
            onClick={onLock}
            style={{ fontSize: "10px", padding: "3px 7px", borderRadius: "5px", background: "transparent", border: "1px solid var(--border-subtle)", color: "var(--text-muted)", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: "3px" }}
          >
            <Lock size={10} /> Lock
          </button>
        </>
      ) : (
        <>
          <input
            type="password"
            value={value}
            onChange={(event) => { setValue(event.target.value); setEmptyHint(false); }}
            onKeyDown={(event) => { if (event.key === "Enter") unlock(); }}
            placeholder="Paste the admin key"
            aria-label="Admin key"
            autoComplete="off"
            data-testid="admin-key-input"
            style={{ width: "170px", background: "rgba(255,255,255,0.05)", color: "#fff", border: "1px solid var(--border-subtle)", borderRadius: "5px", padding: "3px 6px", fontSize: "11px" }}
          />
          <button
            type="button"
            data-testid="admin-key-unlock"
            onClick={unlock}
            style={{ fontSize: "10px", fontWeight: "700", padding: "3px 8px", borderRadius: "5px", background: "rgba(56,189,248,0.16)", border: "1px solid rgba(56,189,248,0.4)", color: "#bae6fd", cursor: "pointer" }}
          >
            Unlock editing
          </button>
        </>
      )}
      {emptyHint && !unlocked && (
        <span data-testid="admin-key-empty" style={{ fontSize: "10px", color: "#fbbf24" }}>Type the key first</span>
      )}
    </div>
  );
}
