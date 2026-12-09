"use client";

import { createPortal } from "react-dom";
import { AlertTriangle, Sparkles } from "lucide-react";

export default function AiFindersCard({
  aiFindersState,
  aiFindersLoading,
  aiFindersSaving,
  aiFindersError,
  showAiFindersConfirm,
  onToggle,
  onCancelConfirm,
  onConfirmEnable,
}) {
  return (
    <>
      <div className="glass-panel" data-testid="ai-finders-card" style={{ padding: "18px 20px", marginBottom: "20px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "16px", flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <Sparkles size={20} color="var(--accent-pink)" />
          <div>
            <div style={{ fontSize: "14px", fontWeight: "700" }}>AI review finders</div>
            <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>
              Team-wide · applies to new analyses only ·{" "}
              <span data-testid="ai-finders-state" style={{ color: aiFindersState === "on" ? "var(--pass)" : "var(--text-secondary)", fontWeight: "700" }}>
                {aiFindersLoading ? "Loading…" : aiFindersState === "on" ? "On" : "Off"}
              </span>
            </div>
            {aiFindersError && (
              <div data-testid="ai-finders-error" style={{ fontSize: "11px", color: "var(--must-fix)", marginTop: "4px" }}>{aiFindersError}</div>
            )}
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={aiFindersState === "on"}
          aria-label="AI review finders"
          data-testid="ai-finders-toggle"
          disabled={aiFindersLoading || aiFindersSaving}
          onClick={onToggle}
          style={{
            position: "relative", width: "52px", height: "28px", borderRadius: "9999px", border: "1px solid var(--border-subtle)",
            background: aiFindersState === "on" ? "rgba(16, 185, 129, 0.35)" : "rgba(255,255,255,0.08)",
            cursor: aiFindersLoading || aiFindersSaving ? "not-allowed" : "pointer", opacity: aiFindersLoading || aiFindersSaving ? 0.6 : 1,
            transition: "all 0.2s ease", flexShrink: 0,
          }}
        >
          <span style={{
            position: "absolute", top: "3px", left: aiFindersState === "on" ? "27px" : "3px", width: "20px", height: "20px",
            borderRadius: "50%", background: aiFindersState === "on" ? "#10b981" : "#94a3b8", transition: "all 0.2s ease",
          }} />
        </button>
      </div>

      {showAiFindersConfirm && typeof document !== "undefined" && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Turn on AI review finders"
          style={{ position: "fixed", inset: 0, zIndex: 10000, background: "rgba(0,0,0,0.65)", display: "flex", alignItems: "center", justifyContent: "center", padding: "20px" }}
        >
          <div className="glass-panel" style={{ maxWidth: "460px", width: "100%", padding: "24px", background: "#12121a" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "10px" }}>
              <AlertTriangle size={20} color="var(--recommended)" />
              <h3 style={{ fontSize: "16px", fontWeight: "800" }}>Turn on AI review finders?</h3>
            </div>
            <p style={{ fontSize: "13px", color: "var(--text-secondary)", lineHeight: 1.55 }}>
              AI finders add extra model calls (brand, audio, visual review), so each analysis is slower and costs more.
              They can add AI-written issues that are not measured checks. Applies to new analyses only.
            </p>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "20px" }}>
              <button type="button" onClick={onCancelConfirm} style={{ padding: "8px 14px", borderRadius: "8px", border: "1px solid var(--border-subtle)", background: "transparent", color: "var(--text-secondary)", cursor: "pointer", fontSize: "12px", fontWeight: "700" }}>
                Cancel
              </button>
              <button type="button" onClick={onConfirmEnable} disabled={aiFindersSaving} style={{ padding: "8px 14px", borderRadius: "8px", border: "none", background: "linear-gradient(135deg, #f43f5e, #e11d48)", color: "#fff", cursor: aiFindersSaving ? "wait" : "pointer", fontSize: "12px", fontWeight: "700", opacity: aiFindersSaving ? 0.7 : 1 }}>
                {aiFindersSaving ? "Saving…" : "Turn on"}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
