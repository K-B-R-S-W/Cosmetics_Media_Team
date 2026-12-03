"use client";

import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  X,
} from "lucide-react";

import { formatCheckDetailsAsText } from "@/lib/checkRunProgress";
import { useDialogBehaviour } from "./useDialogBehaviour";

const ICONS = {
  alert: AlertTriangle,
  check: CheckCircle2,
  clock: Clock,
  slash: Ban,
};

export default function CheckRunDetailsDialog({ open, onClose, outcome }) {
  const { panelRef, onOverlayClick } = useDialogBehaviour(open, onClose);
  const titleId = useId();
  const [expandedRows, setExpandedRows] = useState({});
  const [showRawError, setShowRawError] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (open) {
      setExpandedRows({});
      setShowRawError(false);
      setCopied(false);
    }
  }, [open, outcome?.title, outcome?.sentence]);

  if (!open || !outcome) return null;

  const Icon = ICONS[outcome.icon] || AlertTriangle;

  const handleCopy = async () => {
    try {
      await navigator.clipboard?.writeText(formatCheckDetailsAsText(outcome));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  const content = (
    <div
      onClick={onOverlayClick}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1000,
        background: "rgba(0,0,0,0.68)",
        backdropFilter: "blur(2px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "12px",
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid="check-details-dialog"
        style={{
          width: "min(720px, calc(100vw - 24px))",
          maxHeight: "calc(100vh - 48px)",
          display: "flex",
          flexDirection: "column",
          background: "rgba(11, 14, 20, 0.98)",
          border: "1px solid var(--border-subtle)",
          borderRadius: "14px",
          boxShadow: "0 24px 60px rgba(0,0,0,0.55)",
          overflow: "hidden",
        }}
      >
        <div
          className="tr-outcome-card"
          data-tone={outcome.tone}
          style={{
            border: 0,
            borderBottom: "1px solid var(--border-subtle)",
            borderRadius: 0,
            flex: "0 0 auto",
          }}
        >
          <div style={{ display: "flex", alignItems: "flex-start", gap: "12px", minWidth: 0 }}>
            <span className="tr-outcome-icon" aria-hidden="true">
              <Icon size={18} />
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <h2 id={titleId} className="tr-outcome-title" style={{ fontSize: "15px" }}>
                {outcome.title}
              </h2>
              <p className="tr-outcome-sentence">{outcome.sentence}</p>
              {outcome.chips.length > 0 && (
                <div className="tr-outcome-chips">
                  {outcome.chips.map((chip) => (
                    <span key={chip} className="tr-outcome-chip">{chip}</span>
                  ))}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close details"
              data-testid="check-details-close-x"
              className="tr-btn tr-btn-ghost tr-outcome-dismiss"
              style={{ flex: "0 0 auto", width: "36px", minWidth: "36px", height: "36px" }}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div
          style={{
            flex: "1 1 auto",
            overflowY: "auto",
            overflowX: "hidden",
            padding: "14px 16px",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
          }}
        >
          {outcome.rows.length > 0 ? (
            <div
              style={{
                borderRadius: "10px",
                border: "1px solid var(--border-subtle)",
                background: "rgba(255,255,255,0.02)",
                overflow: "hidden",
              }}
            >
              {outcome.rows.map((row, idx) => {
                const failed = row.state === "failed";
                const isOpen = Boolean(expandedRows[row.id]);
                const hasErrors = row.errors.length > 0;
                return (
                  <div
                    key={row.id}
                    data-testid="check-details-row"
                    data-state={row.state}
                    style={{
                      padding: "9px 12px",
                      borderTop: idx === 0 ? "none" : "1px solid rgba(255,255,255,0.05)",
                      display: "flex",
                      flexDirection: "column",
                      gap: "6px",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: "8px",
                        fontSize: "12px",
                      }}
                    >
                      <span
                        aria-hidden="true"
                        style={{
                          width: "7px",
                          height: "7px",
                          borderRadius: "50%",
                          background: failed ? "#fca5a5" : "#6ee7b7",
                          flex: "0 0 auto",
                        }}
                      />
                      <strong style={{ color: "#fff", fontWeight: 700 }}>{row.name}</strong>
                      <span className="tr-outcome-chip">{row.adsKept} ads kept</span>
                      <span className="tr-outcome-chip">{row.snapshots} snapshots</span>
                      {hasErrors && (
                        <button
                          type="button"
                          onClick={() => setExpandedRows((prev) => ({ ...prev, [row.id]: !prev[row.id] }))}
                          aria-expanded={isOpen}
                          data-testid="check-details-row-error-toggle"
                          style={{
                            marginLeft: "auto",
                            background: "transparent",
                            border: "1px solid var(--border-subtle)",
                            borderRadius: "6px",
                            padding: "2px 8px",
                            fontSize: "11px",
                            fontWeight: 600,
                            color: "#fca5a5",
                            cursor: "pointer",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "4px",
                          }}
                        >
                          {isOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                          {isOpen ? "Hide error" : "Error"}
                        </button>
                      )}
                    </div>
                    {hasErrors && isOpen && (
                      <div
                        data-testid="check-details-row-error"
                        style={{
                          padding: "8px 10px",
                          borderRadius: "6px",
                          background: "rgba(0,0,0,0.3)",
                          border: "1px solid var(--border-subtle)",
                          fontSize: "11px",
                          fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
                          color: "#cbd5e1",
                          whiteSpace: "pre-wrap",
                          overflowWrap: "anywhere",
                        }}
                      >
                        <code>{row.errors.join("\n")}</code>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ fontSize: "12px", color: "var(--text-muted)", padding: "8px 0" }}>
              No per-competitor rows were recorded for this run.
            </div>
          )}

          {outcome.stepLines.length > 0 && (
            <div
              data-testid="check-details-step-lines"
              style={{
                padding: "10px 12px",
                borderRadius: "10px",
                border: "1px solid var(--border-subtle)",
                background: "rgba(255,255,255,0.02)",
                display: "flex",
                flexDirection: "column",
                gap: "4px",
                fontSize: "12px",
                color: "var(--text-secondary)",
              }}
            >
              <strong style={{ fontSize: "11px", color: "var(--text-muted)", textTransform: "uppercase" }}>
                Additional sources
              </strong>
              {outcome.stepLines.map((line) => (
                <div key={line} style={{ overflowWrap: "anywhere" }}>{line}</div>
              ))}
            </div>
          )}

          {outcome.rawError && (
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <button
                type="button"
                onClick={() => setShowRawError((prev) => !prev)}
                aria-expanded={showRawError}
                data-testid="check-details-raw-error-toggle"
                style={{
                  alignSelf: "flex-start",
                  background: "transparent",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: "6px",
                  padding: "4px 10px",
                  fontSize: "11px",
                  fontWeight: 600,
                  color: "#fca5a5",
                  cursor: "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "4px",
                }}
              >
                {showRawError ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                {showRawError ? "Hide technical error" : "Show technical error"}
              </button>
              {showRawError && (
                <div
                  data-testid="check-details-raw-error"
                  style={{
                    padding: "8px 10px",
                    borderRadius: "6px",
                    background: "rgba(0,0,0,0.3)",
                    border: "1px solid var(--border-subtle)",
                    fontSize: "11px",
                    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
                    color: "#cbd5e1",
                    whiteSpace: "pre-wrap",
                    overflowWrap: "anywhere",
                  }}
                >
                  <code>{outcome.rawError}</code>
                </div>
              )}
            </div>
          )}
        </div>

        <div
          style={{
            flex: "0 0 auto",
            padding: "12px 16px",
            borderTop: "1px solid var(--border-subtle)",
            background: "rgba(255,255,255,0.02)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "10px",
          }}
        >
          <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
            {outcome.costText || `${outcome.rows.length} ${outcome.rows.length === 1 ? "competitor" : "competitors"}`}
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <button
              type="button"
              onClick={handleCopy}
              data-testid="check-details-copy"
              className="tr-btn tr-btn-ghost tr-btn-sm"
            >
              <Copy size={13} aria-hidden="true" />
              {copied ? "Copied" : "Copy as text"}
            </button>
            <button
              type="button"
              onClick={onClose}
              data-testid="check-details-close"
              className="tr-btn tr-btn-primary tr-btn-sm"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(content, document.body) : content;
}
