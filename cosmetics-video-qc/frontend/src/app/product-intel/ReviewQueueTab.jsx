"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, ExternalLink, RotateCcw, ShieldCheck, X } from "lucide-react";

import { getReview, postReview, undoRuleDecision } from "@/lib/productIntel/api.js";
import {
  detailLabel,
} from "@/lib/productIntel/constants.js";
import { canConfirm, evidenceRows, reviewReasonLabel } from "@/lib/productIntel/review.js";
import {
  confidenceLabel,
  formatAge,
  formatDateTime,
  formatGap,
  formatLkr,
} from "@/lib/productIntel/format.js";
import { sizeLabel } from "@/lib/productIntel/text.js";
import ProductThumb from "./ProductThumb";
import SearchInput from "./SearchInput";
import SuspectFlags from "./SuspectFlags.jsx";
import useCachedResource from "./useCachedResource";

/**
 * The price gap in plain words plus the figure. The gap never decides a match;
 * it is context for the person, which is what the owner asked to see.
 */
function gapText(row) {
  const ours = Number(row?.our_price);
  const theirs = Number(row?.offer_price);
  if (!Number.isFinite(ours) || !Number.isFinite(theirs) || ours <= 0) {
    return "Gap: not comparable (a price is missing)";
  }
  const difference = theirs - ours;
  const pct = (difference * 100) / ours;
  if (Math.abs(pct) < 0.05) return "Gap: the same price";
  const direction = pct < 0 ? "cheaper" : "dearer";
  return `Gap: ${Math.abs(pct).toFixed(1)}% ${direction} than us (${formatGap(difference, pct)})`;
}

const RULE_LABELS = {
  barcode_differs: "Different barcodes",
  barcode_match: "Barcodes match",
  name_confirmed: "Name confirmed",
  hard_conflict: "Hard conflict",
  below_threshold: "Name too different",
  stale_candidate: "No longer a candidate",
};

/** Why this row needs a person, in plain words. */
const QUESTION_BY_REASON = {
  barcode_conflict: "Both sides have a valid barcode and the two barcodes differ. They are different products unless the store printed the wrong barcode.",
  ambiguous_name: "This competitor listing is similar to more than one of our products, so only a person can say which one it is.",
  size_unknown: "The names agree strongly, but one side does not state a size, so the pair cannot be confirmed automatically.",
};

export default function ReviewQueueTab({ params, setParams, refreshKey, skeleton }) {
  // `match` opens one saved match, whatever its state, from a flagged price.
  const focused = Boolean(params.get("match"));
  const view = focused ? "match" : params.get("view") === "decided" ? "decided" : "pending";
  const loadReview = useCallback((options = {}) => getReview(params, options), [params]);
  const { data, loading, error, reload } = useCachedResource(
    `review?${params.toString()}#${refreshKey}`,
    loadReview,
    { initial: null },
  );
  const [selectedId, setSelectedId] = useState(null);
  const [note, setNote] = useState("");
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
  const counts = data?.counts || {};
  const reasons = data?.filter_options?.reasons || [];
  const reasonCounts = data?.filter_options?.reason_counts || {};

  const decidedSummary = useMemo(() => {
    const recent = data?.recent_decisions || {};
    return Object.entries(recent)
      .sort((left, right) => right[1] - left[1])
      .slice(0, 4);
  }, [data]);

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
          ? "Confirmed. It now counts as a verified match."
          : decision === "reject"
            ? "Rejected. This pair will not come back unless the evidence changes."
            : "Recorded as a different size or variant.",
      );
      setNote("");
      reload();
    } catch (failure) {
      setActionError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  /**
   * Skip: move to the next row WITHOUT recording a decision.
   *
   * Nothing is written, because the owner asked for "Skip" as a way to defer,
   * not to answer. The row stays pending, which is the whole point.
   */
  function skip() {
    const index = rows.findIndex((row) => row.id === selectedId);
    const next = rows[(index + 1) % Math.max(1, rows.length)];
    if (next) setSelectedId(next.id);
    setNotice("Skipped. Nothing was recorded; the pair stays in the queue.");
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
      setNotice("Decision undone. The row is back in the queue.");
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
      setNotice(
        "Rule decision undone. The row is back in the queue and no rule will decide it again.",
      );
      reload();
    } catch (failure) {
      setActionError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) {
    return skeleton || <div className="pi-muted" style={{ padding: 24 }}>Loading review queue…</div>;
  }
  if (error && !data) {
    return (
      <div role="alert" className="pi-notice pi-notice-error" style={{ marginTop: 16 }}>
        {error.message} <button type="button" className="pi-link-button" onClick={reload}>Retry</button>
      </div>
    );
  }

  const pendingCount = counts.pending ?? 0;

  return (
    <div data-testid="review-tab">
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
        <h2 style={{ fontSize: 16, fontWeight: 600, color: "#fff" }}>
          {focused ? "Reviewing one match" : view === "decided" ? "Decided by rules" : `Needs your decision (${pendingCount})`}
        </h2>
        {focused ? (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="pi-ghost-button"
              onClick={() => setParams({ tab: "prices", match: "" })}
              data-testid="review-back-to-prices"
            >
              Back to price comparison
            </button>
            <button type="button" className="pi-ghost-button" onClick={() => setParams({ match: "" })}>
              Show the whole queue
            </button>
          </div>
        ) : (
        <div
          role="group"
          aria-label="Review queue view"
          style={{ display: "inline-flex", padding: 3, gap: 3, borderRadius: 10, background: "rgba(148,163,184,0.10)", border: "1px solid var(--border-subtle)" }}
        >
          <button
            type="button"
            className="pi-tab"
            role="tab"
            aria-selected={view === "pending"}
            onClick={() => setParams({ view: "", reason: "", page: "1" })}
            style={{ padding: "5px 10px" }}
          >
            Pending {pendingCount}
          </button>
          <button
            type="button"
            className="pi-tab"
            role="tab"
            aria-selected={view === "decided"}
            onClick={() => setParams({ view: "decided", reason: "", page: "1" })}
            style={{ padding: "5px 10px" }}
            data-testid="review-decided-toggle"
          >
            Decided by rules {counts.decided_by_rules ?? 0}
          </button>
        </div>
        )}
      </div>

      {focused ? null : (
      <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
        <label style={{ display: "grid", gap: 4 }}>
          <span className="pi-label">Reason</span>
          <select
            value={params.get("reason") || ""}
            onChange={(event) => setParams({ reason: event.target.value, page: "1" })}
            className="pi-control"
            aria-label="Reason"
          >
            <option value="">
              All reasons{rows.length ? ` (${rows.length})` : ""}
            </option>
            {reasons.map((reason) => (
              <option key={reason} value={reason}>
                {detailLabel(reason)}
                {reasonCounts[reason] !== undefined ? ` (${reasonCounts[reason]})` : ""}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: "grid", gap: 4, flex: "1 1 200px", minWidth: 160 }}>
          <span className="pi-label">Search</span>
          <SearchInput
            value={params.get("q") || ""}
            onCommit={(next) => setParams({ q: next, page: "1" })}
            placeholder="Our product or their listing"
          />
        </label>
        <span className="pi-muted" data-testid="review-count">
          {data?.total ?? 0} {view === "decided" ? "decided by rules" : "waiting for you"}
        </span>
      </div>
      )}

      {notice ? (
        <div className="pi-notice pi-notice-info" style={{ marginTop: 10 }}>
          {notice}{" "}
          {lastAction ? (
            <button type="button" className="pi-link-button" onClick={undo} disabled={busy}>
              Undo
            </button>
          ) : null}
        </div>
      ) : null}
      {actionError ? (
        <div role="alert" className="pi-notice pi-notice-error" style={{ marginTop: 10 }}>
          {actionError}
        </div>
      ) : null}

      {rows.length === 0 ? (
        <div className="pi-card" style={{ marginTop: 16, padding: 28, textAlign: "center" }} data-testid="review-empty">
          <ShieldCheck size={22} color="#6ee7b7" style={{ margin: "0 auto 8px" }} />
          <div style={{ fontSize: 14, fontWeight: 600, color: "#fff" }}>{focused ? "Match not found" : "Nothing to review"}</div>
          <p className="pi-muted" style={{ marginTop: 6, maxWidth: 520, marginLeft: "auto", marginRight: "auto" }}>
            {focused
              ? "This match no longer exists."
              : view === "decided"
              ? "No decisions have been made by a rule yet."
              : "No match needs a person right now. The rules settled everything they could on the last scan."}
          </p>
          {decidedSummary.length > 0 ? (
            <div className="pi-small" style={{ marginTop: 12 }}>
              Last automatic decisions:{" "}
              {decidedSummary
                .map(([detail, count]) => `${count} ${detailLabel(detail).toLowerCase()}`)
                .join(" · ")}
            </div>
          ) : null}
        </div>
      ) : (
        <div
          className="pi-review-grid"
          style={{ marginTop: 14, display: "grid", gap: 12, gridTemplateColumns: "minmax(280px, 0.9fr) minmax(320px, 1.1fr)" }}
          data-testid="review-queue"
        >
          <div className="pi-card" style={{ overflow: "hidden", maxHeight: 620, overflowY: "auto" }}>
            {rows.map((row) => {
              const active = row.id === selectedId;
              return (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(row.id);
                    setLastAction(null);
                    setNotice(null);
                  }}
                  style={{
                    display: "block",
                    width: "100%",
                    textAlign: "left",
                    padding: "10px 11px",
                    border: 0,
                    borderBottom: "1px solid rgba(148,163,184,0.10)",
                    background: active ? "rgba(var(--accent-rgb),0.09)" : "transparent",
                    color: "inherit",
                    cursor: "pointer",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ fontSize: 11, fontWeight: 600, color: row.reason === "barcode_conflict" ? "#fca5a5" : "var(--accent)" }}>
                      {focused ? "Opened from a price" : reviewReasonLabel(row)}
                    </span>
                    <span className="pi-small">{formatAge(row.created_at)}</span>
                  </div>
                  <div style={{ marginTop: 4, fontSize: 12, color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {row.our_title}
                  </div>
                  <div className="pi-small" style={{ marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {row.offer_title}
                  </div>
                  <div className="pi-small" style={{ marginTop: 3 }}>
                    {row.store_domain} · {confidenceLabel(row.confidence)}
                  </div>
                  <SuspectFlags flags={row.flags} max={2} />
                </button>
              );
            })}
          </div>

          {selected ? (
            <div className="pi-card" style={{ padding: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <div>
                  <h3 style={{ fontSize: 14, fontWeight: 600, color: "#fff" }}>
                    {focused ? "Is this the same product?" : reviewReasonLabel(selected)}
                  </h3>
                  <div className="pi-small" style={{ marginTop: 3 }}>
                    {selected.store_domain} · queued {formatDateTime(selected.created_at)}
                  </div>
                  {focused ? (
                    <div className="pi-small" data-testid="review-match-state">
                      Current state: {selected.state}
                    </div>
                  ) : null}
                  <SuspectFlags flags={selected.flags} />
                </div>
                <span className="pi-small">{confidenceLabel(selected.confidence)}</span>
              </div>

              {QUESTION_BY_REASON[selected.reason] ? (
                <p className="pi-muted" style={{ marginTop: 8 }}>{QUESTION_BY_REASON[selected.reason]}</p>
              ) : null}

              {selected.system_rule ? (
                <div className="pi-notice pi-notice-info" style={{ marginTop: 10 }} data-testid="review-system-decision">
                  <strong style={{ color: "#fff" }}>Decided by a rule:</strong>{" "}
                  {RULE_LABELS[selected.system_rule] || selected.system_rule}
                  {selected.review_note ? ` · ${selected.review_note}` : ""}
                  <div className="pi-small" style={{ marginTop: 3 }} data-testid="review-decided-by">
                    Decided by {selected.decided_by || "System"}
                  </div>
                </div>
              ) : null}

              <div style={{ marginTop: 12, display: "grid", gap: 8 }}>
                <div className="pi-card" style={{ padding: 10, display: "flex", gap: 9 }}>
                  <ProductThumb name={selected.our_title} url={selected.our_image_url} size={38} />
                  <div style={{ minWidth: 0 }}>
                    <div className="pi-label">Our product</div>
                    <div style={{ marginTop: 3, color: "#fff", fontSize: 12, fontWeight: 600 }}>{selected.our_title}</div>
                    <div className="pi-small">
                      {[selected.our_size ? sizeLabel(selected.our_size) : null, formatLkr(selected.our_price)].filter(Boolean).join(" · ")}
                      {selected.our_sku ? ` · ${selected.our_sku}` : ""}
                    </div>
                  </div>
                </div>
                <div className="pi-card" style={{ padding: 10, display: "flex", gap: 9 }}>
                  <ProductThumb name={selected.offer_title} url={selected.offer_image_url} size={38} />
                  <div style={{ minWidth: 0 }}>
                    <div className="pi-label">Their listing</div>
                    <div style={{ marginTop: 3, color: "#fff", fontSize: 12, fontWeight: 600 }}>{selected.offer_title}</div>
                    <div className="pi-small">
                      {[selected.offer_size ? sizeLabel(selected.offer_size) : null, formatLkr(selected.offer_price)].filter(Boolean).join(" · ")}
                      {" · "}
                      {selected.offer_stock === "in_stock" ? "in stock" : selected.offer_stock === "out_of_stock" ? "out of stock" : "stock not stated"}
                    </div>
                    <div className="pi-small" style={{ marginTop: 3, display: "flex", gap: 8, alignItems: "center" }}>
                      {selected.offer_url ? (
                        <a
                          href={selected.offer_url}
                          target="_blank"
                          rel="noreferrer"
                          aria-label="Open their listing in a new tab"
                          style={{ color: "var(--accent)", display: "inline-flex", alignItems: "center", gap: 3 }}
                        >
                          Open listing <ExternalLink size={10} />
                        </a>
                      ) : (
                        "no link"
                      )}
                      <span>observed {formatAge(selected.observed_at)}</span>
                    </div>
                  </div>
                </div>
                <div className="pi-small" data-testid="review-gap">
                  {gapText(selected)}
                </div>
              </div>

              <div className="pi-small" style={{ marginTop: 8 }}>
                Price is never used to decide a match.
              </div>

              <div className="pi-evidence" style={{ marginTop: 12, overflowX: "auto" }}>
                <table className="pi-table">
                  <thead>
                    <tr>
                      <th>Evidence</th>
                      <th>Ours</th>
                      <th>Theirs</th>
                      <th>Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {evidenceRows(selected).map((row) => (
                      <tr key={row.label}>
                        <td className="pi-small">{row.label}</td>
                        <td style={{ color: "#fff" }}>{row.ours}</td>
                        <td style={{ color: "#fff" }}>{row.theirs}</td>
                        <td className="pi-small">{row.note}</td>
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
                    className="pi-control"
                    style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "#fcd34d", borderColor: "rgba(245,158,11,0.4)", cursor: "pointer" }}
                    data-testid="review-undo-rule"
                  >
                    <RotateCcw size={12} /> Undo this rule decision
                  </button>
                </div>
              ) : (
                <>
                  <label style={{ display: "grid", gap: 4, marginTop: 12 }}>
                    <span className="pi-label">Optional note</span>
                    <input
                      value={note}
                      onChange={(event) => setNote(event.target.value)}
                      placeholder="Why this decision?"
                      className="pi-control"
                    />
                  </label>

                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
                    <button
                      type="button"
                      disabled={busy || !canConfirm(selected)}
                      onClick={() => decide("confirm")}
                      title={canConfirm(selected) ? "Confirm match" : "Confirm is disabled when the barcodes differ"}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                        padding: "8px 12px",
                        borderRadius: 9,
                        border: 0,
                        fontSize: 13,
                        fontWeight: 600,
                        background: canConfirm(selected) ? "linear-gradient(135deg,#059669,#047857)" : "rgba(255,255,255,0.06)",
                        color: canConfirm(selected) ? "#fff" : "var(--text-muted)",
                        cursor: canConfirm(selected) ? "pointer" : "not-allowed",
                      }}
                    >
                      <Check size={13} /> Same product
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => decide("reject")}
                      className="pi-control"
                      style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "#fca5a5", borderColor: "rgba(239,68,68,0.4)", cursor: "pointer" }}
                    >
                      <X size={13} /> Different product
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => decide("different_variant")}
                      className="pi-control"
                      style={{ cursor: "pointer" }}
                    >
                      Different size or variant
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      hidden={focused}
                      onClick={skip}
                      className="pi-control"
                      style={{ cursor: "pointer" }}
                      data-testid="review-skip"
                    >
                      Skip
                    </button>
                  </div>
                  {selected.barcode_conflict ? (
                    <div className="pi-small" style={{ marginTop: 8, color: "#fca5a5" }}>
                      Two different valid barcodes: confirming is disabled. Reject, or mark a different variant.
                    </div>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
        </div>
      )}

      {data && data.pages > 1 ? (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, alignItems: "center", marginTop: 12 }} className="pi-muted">
          <button type="button" className="pi-control" disabled={data.page <= 1} onClick={() => setParams({ page: String(data.page - 1) })}>
            Previous
          </button>
          <span className="pi-num-left">Page {data.page} of {data.pages}</span>
          <button type="button" className="pi-control" disabled={data.page >= data.pages} onClick={() => setParams({ page: String(data.page + 1) })}>
            Next
          </button>
        </div>
      ) : null}
    </div>
  );
}
