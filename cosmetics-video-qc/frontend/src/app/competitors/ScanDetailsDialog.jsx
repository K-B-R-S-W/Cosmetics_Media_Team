"use client";

import { useEffect, useId, useMemo, useState } from "react";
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

import {
  buildScanDetailsModel,
  formatScanDetailsAsText,
} from "@/lib/competitorScanDetails";
import { useDialogBehaviour } from "./useDialogBehaviour";

const ICONS = {
  alert: AlertTriangle,
  check: CheckCircle2,
  clock: Clock,
  slash: Ban,
};

const STATUS_COLORS = {
  ok: "#6ee7b7",
  no_change: "#94a3b8",
  hidden: "#cbd5e1",
  skipped: "#fbbf24",
  failed: "#fca5a5",
};

const PLATFORM_STYLES = {
  instagram: { bg: "rgba(244,63,94,0.14)", border: "rgba(244,63,94,0.35)", color: "#fda4af" },
  tiktok: { bg: "rgba(56,189,248,0.14)", border: "rgba(56,189,248,0.35)", color: "#7dd3fc" },
  youtube: { bg: "rgba(239,68,68,0.14)", border: "rgba(239,68,68,0.35)", color: "#fca5a5" },
  facebook: { bg: "rgba(59,130,246,0.14)", border: "rgba(59,130,246,0.35)", color: "#93c5fd" },
};

function BrandGroupRows({ groups, expandedErrors, onToggleError }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      {groups.map((group) => (
        <div
          key={group.key}
          data-testid="scan-details-group"
          data-brand={group.brand}
          style={{
            borderRadius: "10px",
            border: "1px solid var(--border-subtle)",
            background: "rgba(255,255,255,0.02)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              padding: "8px 12px",
              borderBottom: "1px solid var(--border-subtle)",
              background: "rgba(255,255,255,0.03)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
            }}
          >
            <strong style={{ fontSize: "12px", fontWeight: 700, color: "#fff" }}>
              {group.brand}
            </strong>
            <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
              {group.rows.length} {group.rows.length === 1 ? "profile" : "profiles"}
            </span>
          </div>
          <div style={{ display: "flex", flexDirection: "column" }}>
            {group.rows.map((row, idx) => {
              const pStyle = PLATFORM_STYLES[row.platform] || {
                bg: "rgba(148,163,184,0.12)",
                border: "rgba(148,163,184,0.3)",
                color: "#cbd5e1",
              };
              const isExpanded = Boolean(expandedErrors[row.id]);
              const hasExpandable = Boolean(row.rawError);

              return (
                <div
                  key={row.id}
                  data-testid="scan-details-row"
                  data-status={row.status}
                  style={{
                    padding: "8px 12px",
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
                      minWidth: 0,
                    }}
                  >
                    <span
                      aria-hidden="true"
                      style={{
                        width: "7px",
                        height: "7px",
                        borderRadius: "50%",
                        background: STATUS_COLORS[row.status] || "#94a3b8",
                        flex: "0 0 auto",
                      }}
                    />
                    <span
                      style={{
                        fontSize: "10px",
                        fontWeight: 700,
                        padding: "2px 7px",
                        borderRadius: "999px",
                        background: pStyle.bg,
                        border: `1px solid ${pStyle.border}`,
                        color: pStyle.color,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {row.platformLabel}
                    </span>
                    <span style={{ fontWeight: 700, color: "#fff", whiteSpace: "nowrap" }}>
                      {row.valueText}
                    </span>
                    {row.reasonText && row.reasonText !== row.valueText && (
                      <span
                        style={{
                          color: row.status === "failed" ? "#fca5a5" : "var(--text-secondary)",
                          flex: "1 1 180px",
                          minWidth: 0,
                          overflowWrap: "anywhere",
                        }}
                      >
                        {row.reasonText}
                      </span>
                    )}
                    {hasExpandable && (
                      <button
                        type="button"
                        onClick={() => onToggleError(row.id)}
                        aria-expanded={isExpanded}
                        data-testid="scan-details-error-toggle"
                        style={{
                          marginLeft: "auto",
                          background: "transparent",
                          border: "1px solid var(--border-subtle)",
                          borderRadius: "6px",
                          padding: "2px 8px",
                          fontSize: "11px",
                          fontWeight: 600,
                          color: "var(--text-secondary)",
                          cursor: "pointer",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "4px",
                        }}
                      >
                        {isExpanded ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                        {isExpanded ? "Hide error" : "Details"}
                      </button>
                    )}
                  </div>
                  {hasExpandable && isExpanded && (
                    <div
                      data-testid="scan-details-raw-error"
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
                      <code>{row.rawError}</code>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

export default function ScanDetailsDialog({ open, onClose, scan, outcome }) {
  const { panelRef, onOverlayClick } = useDialogBehaviour(open, onClose);
  const titleId = useId();
  const [selectedFilter, setSelectedFilter] = useState(null);
  const [showCollapsed, setShowCollapsed] = useState(false);
  const [expandedErrors, setExpandedErrors] = useState({});
  const [copied, setCopied] = useState(false);

  const initialModel = useMemo(() => buildScanDetailsModel(scan), [scan]);

  useEffect(() => {
    if (open) {
      setSelectedFilter(null);
      setShowCollapsed(false);
      setExpandedErrors({});
      setCopied(false);
    }
  }, [open, scan?.runId, scan?.finishedAt]);

  const model = useMemo(
    () => buildScanDetailsModel(scan, { filter: selectedFilter }),
    [scan, selectedFilter],
  );

  if (!open || !outcome) return null;

  const Icon = ICONS[outcome.icon] || AlertTriangle;
  const tabs = [
    { key: "all", label: "All", count: initialModel.counts.all },
    { key: "problems", label: "Problems", count: initialModel.counts.problems },
    { key: "updated", label: model.isProfiles ? "Updated" : "New posts", count: initialModel.counts.updated },
    { key: "no_change", label: "No change", count: initialModel.counts.no_change },
  ];

  const toggleError = (rowId) => {
    setExpandedErrors((prev) => ({ ...prev, [rowId]: !prev[rowId] }));
  };

  const handleCopy = async () => {
    const text = formatScanDetailsAsText(model, outcome);
    try {
      await navigator.clipboard?.writeText(text);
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
        data-testid="scan-details"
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
          data-tone={outcome.cardTone}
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
              data-testid="scan-details-close-x"
              className="tr-btn tr-btn-ghost tr-outcome-dismiss"
              style={{ flex: "0 0 auto", width: "36px", minWidth: "36px", height: "36px" }}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div
            role="tablist"
            aria-label="Filter scan results"
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "6px",
              marginTop: "12px",
            }}
          >
            {tabs.map((tab) => {
              const active = model.activeFilter === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`scan-details-tab-${tab.key}`}
                  onClick={() => setSelectedFilter(tab.key)}
                  style={{
                    padding: "5px 10px",
                    borderRadius: "8px",
                    fontSize: "11px",
                    fontWeight: 700,
                    cursor: "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "6px",
                    background: active ? "rgba(var(--accent-rgb),0.18)" : "rgba(255,255,255,0.04)",
                    border: active ? "1px solid var(--accent-pink)" : "1px solid var(--border-subtle)",
                    color: active ? "#fff" : "var(--text-secondary)",
                  }}
                >
                  <span>{tab.label}</span>
                  <span
                    style={{
                      fontSize: "10px",
                      padding: "1px 6px",
                      borderRadius: "999px",
                      background: "rgba(255,255,255,0.08)",
                      color: active ? "var(--accent-soft)" : "var(--text-muted)",
                    }}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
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
          {model.groups.length === 0 && model.collapsedCount === 0 && !model.scanError ? (
            <div
              data-testid="scan-details-empty"
              style={{
                padding: "28px 16px",
                textAlign: "center",
                fontSize: "12px",
                color: "var(--text-muted)",
              }}
            >
              No profiles match this filter.
            </div>
          ) : (
            <>
              {model.groups.length > 0 && (
                <BrandGroupRows
                  groups={model.groups}
                  expandedErrors={expandedErrors}
                  onToggleError={toggleError}
                />
              )}

              {model.collapsedCount > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                  <button
                    type="button"
                    onClick={() => setShowCollapsed((prev) => !prev)}
                    aria-expanded={showCollapsed}
                    data-testid="scan-details-collapsed-toggle"
                    style={{
                      width: "100%",
                      textAlign: "left",
                      padding: "9px 12px",
                      borderRadius: "8px",
                      border: "1px solid var(--border-subtle)",
                      background: "rgba(255,255,255,0.03)",
                      color: "var(--text-secondary)",
                      fontSize: "12px",
                      fontWeight: 600,
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                    }}
                  >
                    {showCollapsed ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                    <span>{model.collapsedLabel}</span>
                  </button>
                  {showCollapsed && (
                    <BrandGroupRows
                      groups={model.collapsedGroups}
                      expandedErrors={expandedErrors}
                      onToggleError={toggleError}
                    />
                  )}
                </div>
              )}

              {model.scanError && (
                <div
                  data-testid="scan-details-run-error"
                  style={{
                    padding: "10px 12px",
                    borderRadius: "8px",
                    border: "1px solid rgba(239,68,68,0.35)",
                    background: "rgba(239,68,68,0.08)",
                    color: "#fca5a5",
                    fontSize: "12px",
                    overflowWrap: "anywhere",
                  }}
                >
                  {model.scanError}
                </div>
              )}
            </>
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
          <span
            data-testid="scan-details-cost"
            style={{ fontSize: "12px", color: "var(--text-muted)" }}
          >
            {model.costText || `${initialModel.counts.all} ${initialModel.counts.all === 1 ? "profile" : "profiles"} checked`}
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <button
              type="button"
              onClick={handleCopy}
              data-testid="scan-details-copy"
              className="tr-btn tr-btn-ghost tr-btn-sm"
            >
              <Copy size={13} aria-hidden="true" />
              {copied ? "Copied" : "Copy as text"}
            </button>
            <button
              type="button"
              onClick={onClose}
              data-testid="scan-details-close"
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
