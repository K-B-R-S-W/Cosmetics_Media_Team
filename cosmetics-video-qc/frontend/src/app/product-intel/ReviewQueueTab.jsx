"use client";

import { useCallback, useEffect, useState } from "react";

import { getReview, postReview, undoRuleDecision } from "@/lib/productIntel/api.js";
import { canConfirm, evidenceRows } from "@/lib/productIntel/review.js";
import { confidenceLabel, formatAge, formatLkr, formatDateTime, reasonLabel } from "@/lib/productIntel/format.js";
import SearchInput from "./SearchInput";
import useCachedResource from "./useCachedResource";

const inputStyle = {
  padding: "7px 9px",
  borderRadius: 8,
  border: "1px solid var(--border-subtle)",
  background: "rgba(15,18,26,0.9)",
  color: "var(--text-primary)",
  fontSize: 12,
};

const button = {
  padding: "7px 11px",
  borderRadius: 8,
  fontSize: 11,
  fontWeight: 800,
  cursor: "pointer",
};

const RULE_LABELS = {
  barcode_differs: "Barcode differs",
  name_confirmed: "Name confirmed",
};

export default function ReviewQueueTab({ params, setParams, refreshKey, skeleton }) {
  const view = params.get("view") === "decided" ? "decided" : "pending";
  const loadReview = useCallback(
    (options = {}) => getReview(params, options),
    [params],
  );
  const { data, loading, error, reload } = useCachedResource(
    `review?${params.toString()}#${refreshKey}`,
    loadReview,
    { initial: null },
  );
  const [selectedId, setSelectedId] = useState(null);
  const [note, setNote] = useState("");
  const [showPrices, setShowPrices] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [lastAction, setLastAction] = useState(null);

  useEffect(() => {
    const rows = data?.rows || [];
    setSelectedId((current) => {
      if (current && rows.some((row) => row.id === current)) return current;
      return rows[0]?.id || null;
    });
  }, [data]);

  const rows = data?.rows || [];
  const selected = rows.find((row) => row.id === selectedId) || null;

  async function decide(decision) {
    if (!selected) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const previousState = selected.state;
      const previousConfidence = selected.confidence;
      await postReview(selected.id, { decision, note: note.trim() || null });
      setLastAction({ row: selected, previousState, previousConfidence });
      setNotice(
        decision === "confirm"
          ? "Match confirmed. It now counts as a verified match."
          : decision === "reject"
            ? "Candidate rejected. This pair will not return unless the evidence materially changes."
            : "Recorded as a different size/variant sibling.",
      );
      setNote("");
      reload();
    } catch (failure) {
      setActionError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  async function undo() {
    if (!lastAction) return;
    setBusy(true);
    setActionError(null);
    try {
      await postReview(lastAction.row.id, {
        decision: "undo",
        previousState: lastAction.previousState,
        previousConfidence: lastAction.previousConfidence,
      });
      setNotice("Decision undone. The candidate is back in the queue.");
      setLastAction(null);
      reload();
    } catch (failure) {
      setActionError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  async function undoRule() {
    if (!selected) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      await undoRuleDecision(selected.id);
      setNotice("Rule decision undone. The candidate is back in the pending queue and will not be decided by a rule again.");
      reload();
    } catch (failure) {
      setActionError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) {
    return skeleton || <div style={{ padding: 24, color: "var(--text-secondary)", fontSize: 13 }}>Loading review queue…</div>;
  }
  if (error && !data) {
    return (
      <div role="alert" style={{ marginTop: 16, padding: 14, borderRadius: 10, border: "1px solid rgba(239,68,68,0.4)", background: "rgba(239,68,68,0.10)", color: "#fca5a5", fontSize: 12 }}>
        {error.message}{" "}
        <button type="button" onClick={reload} style={{ border: 0, background: "transparent", color: "#fff", textDecoration: "underline", cursor: "pointer", fontWeight: 800 }}>Retry</button>
      </div>
    );
  }

  const reasons = data?.filter_options?.reasons || [];
  const reasonCounts = data?.filter_options?.reason_counts || {};
  const counts = data?.counts || {};

  return (
    <div data-testid="review-tab">
      <div style={{ marginTop: 14, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <div role="group" aria-label="Review queue view" style={{ display: "inline-flex", padding: 3, gap: 3, borderRadius: 10, background: "rgba(148,163,184,0.10)", border: "1px solid var(--border-subtle)" }}>
          <button
            type="button"
            aria-pressed={view === "pending"}
            onClick={() => setParams({ view: "", reason: "", page: "1" })}
            style={{ ...button, border: view === "pending" ? "1px solid rgba(56,189,248,0.45)" : "1px solid transparent", background: view === "pending" ? "rgba(56,189,248,0.16)" : "transparent", color: view === "pending" ? "#7dd3fc" : "var(--text-secondary)" }}
          >
            Pending {counts.pending !== null && counts.pending !== undefined ? `(${counts.pending})` : ""}
          </button>
          <button
            type="button"
            aria-pressed={view === "decided"}
            onClick={() => setParams({ view: "decided", reason: "", page: "1" })}
            style={{ ...button, border: view === "decided" ? "1px solid rgba(56,189,248,0.45)" : "1px solid transparent", background: view === "decided" ? "rgba(56,189,248,0.16)" : "transparent", color: view === "decided" ? "#7dd3fc" : "var(--text-secondary)" }}
            data-testid="review-decided-toggle"
          >
            Decided by rules {counts.decided_by_rules ? `(${counts.decided_by_rules})` : ""}
          </button>
        </div>
      </div>

      <div style={{ marginTop: 10, padding: 12, borderRadius: 12, border: "1px solid var(--border-subtle)", background: "var(--bg-card)", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
        <label style={{ display: "grid", gap: 4, fontSize: 10, color: "var(--text-muted)", fontWeight: 800, textTransform: "uppercase" }}>
          Reason
          <select value={params.get("reason") || ""} onChange={(event) => setParams({ reason: event.target.value, page: "1" })} style={inputStyle} aria-label="Reason">
            <option value="">All reasons (barcode conflicts first)</option>
            {reasons.map((reason) => (
              <option key={reason} value={reason}>
                {reasonLabel(reason)}{reasonCounts[reason] !== undefined ? ` (${reasonCounts[reason]})` : ""}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: "grid", gap: 4, fontSize: 10, color: "var(--text-muted)", fontWeight: 800, textTransform: "uppercase", minWidth: 180, flex: 1 }}>
          Search
          <SearchInput value={params.get("q") || ""} onCommit={(next) => setParams({ q: next, page: "1" })} placeholder="Our product or candidate" />
        </label>
        <span style={{ fontSize: 11, color: "var(--text-secondary)" }} data-testid="review-count">
          {data?.total ?? 0} {view === "decided" ? "decided by rules" : "candidates waiting"}
        </span>
      </div>

      {notice && <div style={{ marginTop: 10, padding: "8px 10px", borderRadius: 8, background: "rgba(16,185,129,0.10)", border: "1px solid rgba(16,185,129,0.3)", color: "#6ee7b7", fontSize: 12 }}>{notice} {lastAction && <button type="button" onClick={undo} disabled={busy} style={{ border: 0, background: "transparent", color: "#fff", textDecoration: "underline", cursor: "pointer", fontWeight: 800 }}>Undo</button>}</div>}
      {actionError && <div role="alert" style={{ marginTop: 10, fontSize: 12, color: "#fca5a5" }}>{actionError}</div>}

      {rows.length === 0 ? (
        <div style={{ marginTop: 16, padding: 26, textAlign: "center", borderRadius: 12, border: "1px solid var(--border-subtle)", background: "var(--bg-card)", color: "var(--text-secondary)", fontSize: 12 }} data-testid="review-empty">
          {view === "decided"
            ? "No decisions made by a rule yet."
            : "No candidates waiting. The queue fills after a scan and after matches need a human decision."}
        </div>
      ) : (
        <div className="pi-review-grid" style={{ marginTop: 14, display: "grid", gap: 12, gridTemplateColumns: "minmax(280px, 0.9fr) minmax(320px, 1.1fr)" }} data-testid="review-queue">
          <div style={{ border: "1px solid var(--border-subtle)", borderRadius: 12, overflow: "hidden", background: "var(--bg-card)", maxHeight: 620, overflowY: "auto" }}>
            {rows.map((row) => {
              const active = row.id === selectedId;
              return (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => { setSelectedId(row.id); setLastAction(null); setNotice(null); }}
                  style={{
                    display: "block",
                    width: "100%",
                    textAlign: "left",
                    padding: "10px 11px",
                    border: 0,
                    borderBottom: "1px solid var(--border-subtle)",
                    background: active ? "rgba(56,189,248,0.10)" : "transparent",
                    color: "inherit",
                    cursor: "pointer",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ fontSize: 11, fontWeight: 800, color: row.barcode_conflict ? "#fca5a5" : row.reason === "edition_unverified" ? "#fcd34d" : "#7dd3fc" }}>
                      {reasonLabel(row.reason)}
                    </span>
                    <span style={{ fontSize: 10, color: "var(--text-muted)" }}>{formatAge(row.created_at)}</span>
                  </div>
                  <div style={{ marginTop: 4, fontSize: 11, color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.our_title}</div>
                  <div style={{ marginTop: 2, fontSize: 10, color: "var(--text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.offer_title}</div>
                  <div style={{ marginTop: 3, fontSize: 10, color: "var(--text-muted)" }}>
                    {row.store_domain} · {confidenceLabel(row.confidence)}
                    {row.system_rule ? ` · ${RULE_LABELS[row.system_rule] || row.system_rule}` : ""}
                  </div>
                </button>
              );
            })}
          </div>

          {selected && (
            <div style={{ border: "1px solid var(--border-subtle)", borderRadius: 12, background: "var(--bg-card)", padding: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <div>
                  <h2 style={{ fontSize: 14, fontWeight: 800, color: "#fff" }}>{reasonLabel(selected.reason)}</h2>
                  <p style={{ marginTop: 3, fontSize: 10, color: "var(--text-muted)" }}>{selected.store_domain} · queued {formatDateTime(selected.created_at)}</p>
                </div>
                <span style={{ fontSize: 10, color: "var(--text-secondary)" }}>{confidenceLabel(selected.confidence)}</span>
              </div>

              {selected.system_rule && (
                <div style={{ marginTop: 10, padding: 10, borderRadius: 9, background: "rgba(56,189,248,0.08)", border: "1px solid rgba(56,189,248,0.25)", fontSize: 11, color: "#bae6fd" }} data-testid="review-system-decision">
                  <strong style={{ color: "#fff" }}>Decided by a rule:</strong>{" "}
                  {RULE_LABELS[selected.system_rule] || selected.system_rule}
                  {selected.review_note ? ` · ${selected.review_note}` : ""}
                  <div style={{ marginTop: 3, fontSize: 10, color: "var(--text-muted)" }} data-testid="review-decided-by">
                    Decided by {selected.decided_by || "System"}
                  </div>
                </div>
              )}

              <div style={{ marginTop: 12, display: "grid", gap: 8 }}>
                <div style={{ padding: 10, borderRadius: 9, background: "rgba(15,18,26,0.6)" }}>
                  <div style={{ fontSize: 9, color: "var(--text-muted)", textTransform: "uppercase", fontWeight: 800 }}>Our product</div>
                  <div style={{ marginTop: 3, color: "#fff", fontSize: 12, fontWeight: 700 }}>{selected.our_title}</div>
                  <div style={{ color: "var(--text-secondary)", fontSize: 10 }}>{selected.our_sku || "—"}</div>
                </div>
                <div style={{ padding: 10, borderRadius: 9, background: "rgba(15,18,26,0.6)" }}>
                  <div style={{ fontSize: 9, color: "var(--text-muted)", textTransform: "uppercase", fontWeight: 800 }}>Candidate</div>
                  <div style={{ marginTop: 3, color: "#fff", fontSize: 12, fontWeight: 700 }}>{selected.offer_title}</div>
                  <div style={{ color: "var(--text-secondary)", fontSize: 10 }}>
                    {selected.offer_url ? <a href={selected.offer_url} target="_blank" rel="noreferrer" style={{ color: "#7dd3fc" }}>source</a> : "—"} · observed {formatAge(selected.observed_at)}
                  </div>
                </div>
              </div>

              <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 10, fontSize: 11, color: "var(--text-secondary)" }}>
                <input type="checkbox" checked={showPrices} onChange={(event) => setShowPrices(event.target.checked)} />
                Show prices (reference only)
              </label>
              {showPrices && (
                <div style={{ marginTop: 8, display: "grid", gap: 4, fontSize: 11, padding: 9, borderRadius: 8, background: "rgba(148,163,184,0.07)" }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}><span>Our price</span><strong>{formatLkr(selected.our_price)}</strong></div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}><span>Candidate price</span><strong>{formatLkr(selected.offer_price)}</strong></div>
                  <div style={{ color: "var(--text-muted)", fontSize: 10 }}>Prices are never used to decide a match.</div>
                </div>
              )}

              <div className="pi-evidence" style={{ marginTop: 12, overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 10 }}>
                  <thead>
                    <tr style={{ color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.4, fontSize: 9 }}>
                      <th style={{ textAlign: "left", padding: "5px 6px" }}>Evidence</th>
                      <th style={{ textAlign: "left", padding: "5px 6px" }}>Ours</th>
                      <th style={{ textAlign: "left", padding: "5px 6px" }}>Theirs</th>
                      <th style={{ textAlign: "left", padding: "5px 6px" }}>Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {evidenceRows(selected).map((row) => (
                      <tr key={row.label} style={{ borderTop: "1px solid var(--border-subtle)" }}>
                        <td style={{ padding: "5px 6px", color: "var(--text-secondary)" }}>{row.label}</td>
                        <td style={{ padding: "5px 6px", color: "#fff" }}>{row.ours}</td>
                        <td style={{ padding: "5px 6px", color: "#fff" }}>{row.theirs}</td>
                        <td style={{ padding: "5px 6px", color: "var(--text-muted)" }}>{row.note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {view === "decided" ? (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={undoRule}
                    style={{ ...button, border: "1px solid rgba(245,158,11,0.4)", background: "rgba(245,158,11,0.10)", color: "#fcd34d" }}
                    data-testid="review-undo-rule"
                  >
                    Undo this rule decision
                  </button>
                </div>
              ) : (
                <>
                  <label style={{ display: "grid", gap: 4, marginTop: 12, fontSize: 10, color: "var(--text-muted)", fontWeight: 800, textTransform: "uppercase" }}>
                    Optional note
                    <input value={note} onChange={(event) => setNote(event.target.value)} placeholder="Why this decision?" style={inputStyle} />
                  </label>

                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
                    <button type="button" disabled={busy || !canConfirm(selected)} onClick={() => decide("confirm")} style={{ ...button, border: 0, background: canConfirm(selected) ? "linear-gradient(135deg,#059669,#047857)" : "rgba(255,255,255,0.06)", color: canConfirm(selected) ? "#fff" : "var(--text-muted)", cursor: canConfirm(selected) ? "pointer" : "not-allowed" }} title={canConfirm(selected) ? "Confirm match" : "Confirm is disabled on a barcode conflict"}>
                      Confirm Match
                    </button>
                    <button type="button" disabled={busy} onClick={() => decide("reject")} style={{ ...button, border: "1px solid rgba(239,68,68,0.4)", background: "rgba(239,68,68,0.10)", color: "#fca5a5" }}>
                      Reject Match
                    </button>
                    <button type="button" disabled={busy} onClick={() => decide("different_variant")} style={{ ...button, border: "1px solid rgba(245,158,11,0.4)", background: "rgba(245,158,11,0.10)", color: "#fcd34d" }}>
                      Different Variant
                    </button>
                  </div>
                  {selected.barcode_conflict && <div style={{ marginTop: 8, fontSize: 10, color: "#fca5a5" }}>Two different valid barcodes: Confirm Match is disabled. Reject or mark a different variant.</div>}
                </>
              )}
            </div>
          )}
        </div>
      )}

      {data && data.pages > 1 && (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, alignItems: "center", marginTop: 12, fontSize: 12, color: "var(--text-secondary)" }}>
          <button type="button" disabled={data.page <= 1} onClick={() => setParams({ page: String(data.page - 1) })} style={inputStyle}>Previous</button>
          <span>Page {data.page} of {data.pages}</span>
          <button type="button" disabled={data.page >= data.pages} onClick={() => setParams({ page: String(data.page + 1) })} style={inputStyle}>Next</button>
        </div>
      )}
    </div>
  );
}
