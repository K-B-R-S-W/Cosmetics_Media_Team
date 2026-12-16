"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Pencil, Plus, RotateCcw, ToggleLeft, ToggleRight, Trash2, X } from "lucide-react";

import {
  SEED_KIND_LABELS,
  YOUTUBE_CHART_CATEGORIES,
  displaySeedLabel,
  displaySeedTerm,
  kindsForPlatform,
  seedPlatform,
  validateSeed,
} from "@/lib/trends/seeds.js";
import {
  PLATFORM_LABELS,
  REGIONS,
  REGION_LABELS,
  SCANNABLE_PLATFORMS,
} from "@/lib/trends/constants.js";
import { categoryLabel } from "@/lib/trends/format.js";
import { BRAND } from "@/lib/brand";
import TrendsCategoriesPanel from "./TrendsCategoriesPanel";
import {
  FOCUSABLE_SELECTOR,
  bodyOverflowFor,
  isEscapeKey,
  isOverlayClick,
  nextFocusIndex,
} from "@/lib/dialogA11y";

/**
 * The confirm dialog's behaviour: Esc closes, an overlay click closes, Tab is trapped
 * and focus returns to the opener. It uses the same shared helpers as the Trends
 * dialogs (lib/dialogA11y) without importing another page's component tree.
 */
function useConfirmDialog(open, onClose) {
  const panelRef = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open || typeof document === "undefined") return undefined;
    const opener = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = bodyOverflowFor(true);

    const panel = panelRef.current;
    const focusables = () => (panel ? Array.from(panel.querySelectorAll(FOCUSABLE_SELECTOR)) : []);
    const first = focusables()[0];
    if (first && typeof first.focus === "function") first.focus();
    else if (panel && typeof panel.focus === "function") panel.focus();

    const onKeyDown = (event) => {
      if (isEscapeKey(event)) {
        event.preventDefault();
        closeRef.current?.();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusables();
      if (!items.length) return;
      const next = nextFocusIndex(items.indexOf(document.activeElement), items.length, event.shiftKey);
      if (next >= 0) {
        event.preventDefault();
        items[next].focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.body.style.overflow = previousOverflow;
      if (opener && typeof opener.focus === "function") opener.focus();
    };
  }, [open]);

  return {
    panelRef,
    onOverlayClick: (event) => {
      if (isOverlayClick(event)) closeRef.current?.();
    },
  };
}

const FIELD = {
  width: "100%",
  minWidth: 0,
  padding: "8px 10px",
  borderRadius: "6px",
  background: "rgba(0,0,0,0.3)",
  border: "1px solid var(--border-subtle)",
  color: "#fff",
  fontSize: "12px",
};

const LABEL = {
  display: "block",
  fontSize: "10px",
  fontWeight: 700,
  letterSpacing: "0.05em",
  color: "var(--text-muted)",
  marginBottom: "4px",
};

/**
 * The pencil and the trash share this exact box, so the two controls look and hit the
 * same: 32x32 with the icon centred. The trash only tints on hover (see
 * `.tr-icon-danger` in globals.css) — never a filled red button.
 */
const ICON_BUTTON = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: "32px",
  height: "32px",
  padding: 0,
  borderRadius: "7px",
  background: "transparent",
  border: "1px solid transparent",
  color: "var(--text-muted)",
  cursor: "pointer",
  textDecoration: "none",
  fontSize: "inherit",
  fontFamily: "inherit",
  lineHeight: 1,
};

function Counts({ counts }) {
  const safe = counts || { found: 0, hidden: 0, shortlisted: 0 };
  return (
    <span
      style={{ fontSize: "11px", color: "var(--text-muted)", whiteSpace: "nowrap" }}
      title="Reels this source has found, how many were hidden, and how many are on the Shortlist"
      data-testid="trends-seed-counts"
    >
      {safe.found} found · {safe.hidden} hidden · {safe.shortlisted} shortlisted
    </span>
  );
}

/**
 * Settings -> Trends sources.
 *
 * The eight search terms a scan runs, with the counts they produced. A source is
 * never deleted: it can be switched off, because the item rows point at its term.
 * Term and kind are editable in place; the route refuses a duplicate pair.
 *
 * Same card treatment as the neighbouring Settings panels (18px padding, 10px
 * radius, rgba(255,255,255,0.02) fill, one subtle border) and calm states: an
 * empty list explains itself, and a failure offers Retry instead of an alert.
 */
export default function TrendsSourcesCard() {
  const [seeds, setSeeds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [draft, setDraft] = useState({ term: "", kind: "search", category: "", region: "global" });
  const [adding, setAdding] = useState(false);
  const [newSeed, setNewSeed] = useState({ term: "", kind: "search", category: "", region: "global" });
  // Sources are grouped by platform; one platform is shown at a time.
  const [platform, setPlatform] = useState("tiktok");
  const [categories, setCategories] = useState([]);
  const [formError, setFormError] = useState(null);
  // The source waiting for deletion confirmation.
  const [deleteTarget, setDeleteTarget] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/trends/seeds", { cache: "no-store" });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not load the Trend sources");
      setSeeds(Array.isArray(body.seeds) ? body.seeds : []);
      setCategories(Array.isArray(body.categories) ? body.categories : []);
    } catch (err) {
      setError(err.message || "Could not load the Trend sources");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  function flash(message) {
    setNotice(message);
    setTimeout(() => setNotice(null), 4000);
  }

  async function save(seedId, patch, successMessage) {
    setBusyId(seedId);
    setFormError(null);
    try {
      const response = await fetch("/api/trends/seeds", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seedId, ...patch }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not save the source");
      setSeeds((prev) => prev.map((seed) => (
        Number(seed.id) === Number(seedId) ? { ...seed, ...body.seed } : seed
      )));
      flash(successMessage);
      return true;
    } catch (err) {
      setFormError(err.message || "Could not save the source");
      return false;
    } finally {
      setBusyId(null);
    }
  }

  /**
   * Delete one source. The row disappears without a reload; the reels it found keep
   * their `found_by` term because there is no foreign key to cascade.
   */
  async function confirmDelete() {
    const seed = deleteTarget;
    if (!seed) return;
    setFormError(null);
    setBusyId(seed.id);
    try {
      const response = await fetch("/api/trends/seeds", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seedId: seed.id }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not delete the source");
      setSeeds((prev) => prev.filter((row) => Number(row.id) !== Number(seed.id)));
      setDeleteTarget(null);
      if (Number(editingId) === Number(seed.id)) setEditingId(null);
      flash(`"${displaySeedTerm(seed.term, seed.kind)}" deleted`);
    } catch (err) {
      // The row stays. The calm error above the list explains why, and Retry is the
      // trash button again.
      setDeleteTarget(null);
      setFormError(err.message || "Could not delete the source");
    } finally {
      setBusyId(null);
    }
  }

  async function addSeed() {
    const checked = validateSeed({ ...newSeed, platform });
    if (!checked.ok) {
      setFormError(checked.error);
      return;
    }
    setBusyId("new");
    setFormError(null);
    try {
      const response = await fetch("/api/trends/seeds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          term: checked.term,
          kind: newSeed.kind,
          platform,
          category: newSeed.category || null,
          region: newSeed.region,
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not add the source");
      setSeeds((prev) => [...prev, body.seed]);
      setNewSeed({ term: "", kind: kindsForPlatform(platform)[0], category: "", region: "global" });
      setAdding(false);
      flash("Source added");
    } catch (err) {
      setFormError(err.message || "Could not add the source");
    } finally {
      setBusyId(null);
    }
  }

  async function saveEdit(seed) {
    const checked = validateSeed({ ...draft, platform: seedPlatform(seed) });
    if (!checked.ok) {
      setFormError(checked.error);
      return;
    }
    const saved = await save(
      seed.id,
      { term: checked.term, kind: draft.kind, category: draft.category || null, region: draft.region },
      "Source updated",
    );
    if (saved) setEditingId(null);
  }

  const activeCount = seeds.filter((seed) => seed.is_active).length;
  const visibleSeeds = seeds.filter((seed) => seedPlatform(seed) === platform);
  const platformKinds = kindsForPlatform(platform);

  function switchPlatform(next) {
    setPlatform(next);
    setEditingId(null);
    setAdding(false);
    setFormError(null);
    setNewSeed({ term: "", kind: kindsForPlatform(next)[0], category: "", region: "global" });
  }

  return (
    <>
    <div
      data-testid="trends-sources-card"
      style={{
        padding: "18px",
        borderRadius: "10px",
        background: "rgba(255,255,255,0.02)",
        border: "1px solid var(--border-subtle)",
        minWidth: 0,
      }}
    >
      <div
        style={{
          display: "flex", flexWrap: "wrap", gap: "10px",
          justifyContent: "space-between", alignItems: "center", marginBottom: "14px",
        }}
      >
        <div style={{ minWidth: 0, flex: "1 1 220px" }}>
          <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
            {error
              // Never claim "0 of 0" when the list failed to load: that reads as
              // "there are no sources" rather than "we could not read them".
              ? "The sources could not be read."
              : seeds.length === 0
                // Deleting the last source is a real state, and it has its own sentence.
                ? "No sources. Add one to scan."
                : `${activeCount} of ${seeds.length} sources on. A scan runs every source that is on.`}
          </span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <button
            type="button"
            onClick={load}
            disabled={loading}
            style={{
              display: "flex", alignItems: "center", gap: "5px", padding: "7px 12px",
              borderRadius: "8px", background: "rgba(255,255,255,0.04)",
              border: "1px solid var(--border-subtle)", color: "var(--text-secondary)",
              fontSize: "12px", fontWeight: "600",
              cursor: loading ? "wait" : "pointer", whiteSpace: "nowrap",
            }}
          >
            <RotateCcw size={13} /> <span>Refresh</span>
          </button>
          <button
            type="button"
            data-testid="trends-seed-add"
            onClick={() => {
              setAdding((prev) => !prev);
              setFormError(null);
              setNewSeed({ term: "", kind: kindsForPlatform(platform)[0], category: "", region: "global" });
            }}
            disabled={adding}
            style={{
              display: "flex", alignItems: "center", gap: "6px", padding: "7px 14px",
              borderRadius: "8px", background: "rgba(16, 185, 129, 0.12)",
              border: "1px solid rgba(16, 185, 129, 0.35)", color: "#10b981",
              fontSize: "12px", fontWeight: "700",
              cursor: adding ? "not-allowed" : "pointer", whiteSpace: "nowrap",
            }}
          >
            <Plus size={14} /> <span>Add source</span>
          </button>
        </div>
      </div>

      <div
        role="tablist"
        aria-label="Source platform"
        data-testid="trends-seed-platforms"
        style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "12px" }}
      >
        {SCANNABLE_PLATFORMS.map((id) => {
          const selected = platform === id;
          const count = seeds.filter((seed) => seedPlatform(seed) === id).length;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => switchPlatform(id)}
              data-testid={`trends-seed-platform-${id}`}
              style={{
                display: "inline-flex", alignItems: "center", gap: "6px", padding: "6px 12px",
                borderRadius: "9999px", fontSize: "12px", fontWeight: "700", cursor: "pointer",
                background: selected ? "rgba(255,255,255,0.08)" : "transparent",
                border: "1px solid var(--border-subtle)",
                color: selected ? "#fff" : "var(--text-secondary)",
              }}
            >
              {PLATFORM_LABELS[id]}
              <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>{count}</span>
            </button>
          );
        })}
      </div>

      {notice ? (
        <div
          role="status"
          data-testid="trends-seed-notice"
          style={{
            marginBottom: "10px", padding: "8px 12px", borderRadius: "8px",
            fontSize: "12px", fontWeight: "600", color: "#10b981",
            background: "rgba(16, 185, 129, 0.1)", border: "1px solid rgba(16, 185, 129, 0.3)",
          }}
        >
          {notice}
        </div>
      ) : null}

      {formError ? (
        <p
          role="alert"
          data-testid="trends-seed-error"
          style={{
            display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px",
            marginBottom: "10px", fontSize: "12px", fontWeight: "600", color: "#fca5a5",
          }}
        >
          <span>{formError}</span>
          {/* Nothing was lost: the row is still there, so the action can simply be
              retried. Re-reading the list clears a stale message. */}
          <button
            type="button"
            onClick={load}
            style={{
              padding: "3px 10px", borderRadius: "6px", background: "rgba(239,68,68,0.14)",
              border: "1px solid rgba(239,68,68,0.35)", color: "#fca5a5",
              fontSize: "11px", fontWeight: "700", cursor: "pointer",
            }}
          >
            Retry
          </button>
        </p>
      ) : null}

      {adding ? (
        <div
          data-testid="trends-seed-new"
          style={{
            display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 160px), 1fr))",
            gap: "10px", alignItems: "end", padding: "12px", marginBottom: "12px",
            borderRadius: "8px", background: "rgba(0,0,0,0.2)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <label>
            <span style={LABEL}>{newSeed.kind === "youtube_chart" ? "YOUTUBE CATEGORY" : "SEARCH TERM"}</span>
            {newSeed.kind === "youtube_chart" ? (
              <select
                value={newSeed.term}
                onChange={(event) => setNewSeed((prev) => ({ ...prev, term: event.target.value }))}
                data-testid="trends-seed-new-term"
                style={FIELD}
              >
                <option value="">Choose a category</option>
                {YOUTUBE_CHART_CATEGORIES.map((cat) => (
                  <option key={cat.id} value={cat.id}>{cat.label}</option>
                ))}
              </select>
            ) : (
              <input
                autoFocus
                value={newSeed.term}
                onChange={(event) => setNewSeed((prev) => ({ ...prev, term: event.target.value }))}
                onKeyDown={(event) => { if (event.key === "Enter") addSeed(); }}
                placeholder={platform === "instagram"
                  ? `One word, e.g. ${BRAND.isDefault ? "skincare" : "review"}`
                  : `e.g. ${BRAND.isDefault ? "makeup counter skit" : "shop assistant skit"}`}
                maxLength={80}
                data-testid="trends-seed-new-term"
                style={FIELD}
              />
            )}
          </label>
          <label>
            <span style={LABEL}>KIND</span>
            <select
              value={newSeed.kind}
              onChange={(event) => setNewSeed((prev) => ({
                ...prev,
                kind: event.target.value,
                // A chart source holds a category id, not typed text: only that switch
                // clears the term, so a term already typed is never lost.
                term: (event.target.value === "youtube_chart") !== (prev.kind === "youtube_chart")
                  ? ""
                  : prev.term,
              }))}
              data-testid="trends-seed-new-kind"
              style={FIELD}
            >
              {platformKinds.map((kind) => (
                <option key={kind} value={kind}>{SEED_KIND_LABELS[kind]}</option>
              ))}
            </select>
          </label>
          <label>
            <span style={LABEL}>CATEGORY</span>
            <select
              value={newSeed.category}
              onChange={(event) => setNewSeed((prev) => ({ ...prev, category: event.target.value }))}
              data-testid="trends-seed-new-category"
              style={FIELD}
            >
              <option value="">No category</option>
              {categories.map((cat) => (
                <option key={cat.slug} value={cat.slug}>{cat.label}</option>
              ))}
            </select>
          </label>
          <label>
            <span style={LABEL}>REGION</span>
            <select
              value={newSeed.region}
              onChange={(event) => setNewSeed((prev) => ({ ...prev, region: event.target.value }))}
              data-testid="trends-seed-new-region"
              style={FIELD}
            >
              {REGIONS.map((region) => (
                <option key={region} value={region}>{REGION_LABELS[region]}</option>
              ))}
            </select>
          </label>
          <div style={{ display: "flex", gap: "8px" }}>
            <button
              type="button"
              onClick={addSeed}
              disabled={busyId === "new"}
              data-testid="trends-seed-new-save"
              style={{
                display: "flex", alignItems: "center", gap: "5px", padding: "8px 12px",
                borderRadius: "8px", background: "rgba(16,185,129,0.12)",
                border: "1px solid rgba(16,185,129,0.35)", color: "#10b981",
                fontSize: "12px", fontWeight: "700", cursor: "pointer",
              }}
            >
              <Check size={13} /> {busyId === "new" ? "Adding..." : "Add"}
            </button>
            <button
              type="button"
              onClick={() => { setAdding(false); setFormError(null); }}
              style={{
                display: "flex", alignItems: "center", gap: "5px", padding: "8px 12px",
                borderRadius: "8px", background: "rgba(255,255,255,0.04)",
                border: "1px solid var(--border-subtle)", color: "var(--text-secondary)",
                fontSize: "12px", fontWeight: "600", cursor: "pointer",
              }}
            >
              <X size={13} /> Cancel
            </button>
          </div>
        </div>
      ) : null}

      {loading ? (
        <p style={{ padding: "10px 0", fontSize: "12px", color: "var(--text-muted)" }} data-testid="trends-seed-loading">
          Loading sources...
        </p>
      ) : error ? (
        <div
          role="alert"
          data-testid="trends-seed-load-error"
          style={{
            display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px",
            padding: "12px 14px", borderRadius: "8px", fontSize: "12px",
            color: "#fca5a5", background: "rgba(239,68,68,0.08)",
            border: "1px solid rgba(239,68,68,0.3)",
          }}
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={load}
            style={{
              padding: "5px 12px", borderRadius: "7px", background: "rgba(239,68,68,0.14)",
              border: "1px solid rgba(239,68,68,0.35)", color: "#fca5a5",
              fontSize: "11px", fontWeight: "700", cursor: "pointer",
            }}
          >
            Retry
          </button>
        </div>
      ) : visibleSeeds.length === 0 ? (
        <p
          data-testid="trends-seed-empty"
          style={{
            padding: "24px", textAlign: "center", color: "var(--text-muted)",
            fontSize: "13px", borderRadius: "8px", border: "1px dashed var(--border-subtle)",
          }}
        >
          {seeds.length === 0
            ? "No sources. Add one to scan."
            : `No ${PLATFORM_LABELS[platform]} sources. Add one to scan ${PLATFORM_LABELS[platform]}.`}
        </p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {visibleSeeds.map((seed) => {
            const editing = Number(editingId) === Number(seed.id);
            return (
              <div
                key={seed.id}
                data-testid="trends-seed-row"
                data-seed-kind={seed.kind}
                style={{
                  display: "grid",
                  /* The term takes the row; the kind and the controls sit on a second
                     line when there is no room, so a long term can never collide with
                     "Search" on a phone. */
                  gridTemplateColumns: "minmax(0, 1fr) auto",
                  gap: "6px 10px",
                  alignItems: "center",
                  padding: "10px 12px",
                  borderRadius: "8px",
                  background: seed.is_active ? "rgba(255,255,255,0.015)" : "rgba(255,255,255,0.005)",
                  border: "1px solid var(--border-subtle)",
                  opacity: seed.is_active ? 1 : 0.6,
                }}
              >
                {editing ? (
                  <>
                    <label style={{ gridColumn: "1 / -1" }}>
                      <span style={LABEL}>{draft.kind === "youtube_chart" ? "YOUTUBE CATEGORY" : "SEARCH TERM"}</span>
                      {draft.kind === "youtube_chart" ? (
                        <select
                          value={draft.term}
                          onChange={(event) => setDraft((prev) => ({ ...prev, term: event.target.value }))}
                          data-testid="trends-seed-edit-term"
                          style={FIELD}
                        >
                          {YOUTUBE_CHART_CATEGORIES.map((cat) => (
                            <option key={cat.id} value={cat.id}>{cat.label}</option>
                          ))}
                        </select>
                      ) : (
                        <input
                          autoFocus
                          value={draft.term}
                          onChange={(event) => setDraft((prev) => ({ ...prev, term: event.target.value }))}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") saveEdit(seed);
                            if (event.key === "Escape") setEditingId(null);
                          }}
                          maxLength={80}
                          data-testid="trends-seed-edit-term"
                          style={FIELD}
                        />
                      )}
                    </label>
                    <label>
                      <span style={LABEL}>KIND</span>
                      <select
                        value={draft.kind}
                        onChange={(event) => setDraft((prev) => ({ ...prev, kind: event.target.value }))}
                        data-testid="trends-seed-edit-kind"
                        style={FIELD}
                      >
                        {kindsForPlatform(seedPlatform(seed)).map((kind) => (
                          <option key={kind} value={kind}>{SEED_KIND_LABELS[kind]}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span style={LABEL}>CATEGORY</span>
                      <select
                        value={draft.category}
                        onChange={(event) => setDraft((prev) => ({ ...prev, category: event.target.value }))}
                        data-testid="trends-seed-edit-category"
                        style={FIELD}
                      >
                        <option value="">No category</option>
                        {categories.map((cat) => (
                          <option key={cat.slug} value={cat.slug}>{cat.label}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span style={LABEL}>REGION</span>
                      <select
                        value={draft.region}
                        onChange={(event) => setDraft((prev) => ({ ...prev, region: event.target.value }))}
                        data-testid="trends-seed-edit-region"
                        style={FIELD}
                      >
                        {REGIONS.map((region) => (
                          <option key={region} value={region}>{REGION_LABELS[region]}</option>
                        ))}
                      </select>
                    </label>
                    <div style={{ display: "flex", gap: "6px" }}>
                      <button
                        type="button"
                        onClick={() => saveEdit(seed)}
                        disabled={busyId === seed.id}
                        data-testid="trends-seed-edit-save"
                        title="Save this source"
                        style={{
                          display: "flex", alignItems: "center", gap: "4px", padding: "7px 10px",
                          borderRadius: "7px", background: "rgba(16,185,129,0.12)",
                          border: "1px solid rgba(16,185,129,0.35)", color: "#10b981",
                          fontSize: "11px", fontWeight: "700", cursor: "pointer",
                        }}
                      >
                        <Check size={12} /> Save
                      </button>
                      <button
                        type="button"
                        onClick={() => { setEditingId(null); setFormError(null); }}
                        title="Cancel the edit"
                        style={{
                          display: "flex", alignItems: "center", padding: "7px 9px",
                          borderRadius: "7px", background: "rgba(255,255,255,0.04)",
                          border: "1px solid var(--border-subtle)", color: "var(--text-secondary)",
                          cursor: "pointer",
                        }}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div style={{ minWidth: 0 }}>
                      <span
                        title={displaySeedLabel(seed)}
                        style={{
                          display: "block", fontSize: "12px", fontWeight: "600", color: "#fff",
                          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                        }}
                      >
                        {displaySeedLabel(seed)}
                      </span>
                      <span
                        style={{ display: "block", fontSize: "11px", color: "var(--text-muted)" }}
                        data-testid="trends-seed-meta"
                      >
                        {[
                          SEED_KIND_LABELS[seed.kind] || seed.kind,
                          seed.category ? categoryLabel(seed.category, categories) : "No category",
                          REGION_LABELS[seed.region] || REGION_LABELS.global,
                        ].join(" · ")}
                      </span>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "2px" }}>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(seed.id);
                          setDraft({
                            term: seed.term,
                            kind: seed.kind,
                            category: seed.category || "",
                            region: seed.region || "global",
                          });
                          setFormError(null);
                        }}
                        aria-label={`Edit ${displaySeedTerm(seed.term, seed.kind)}`}
                        title="Edit this source"
                        data-testid="trends-seed-edit"
                        style={ICON_BUTTON}
                      >
                        <Pencil size={14} />
                      </button>
                      {/* Same hit area as the pencil (32px). Deletion is a separate,
                          confirmed action; the switch below stays the pause. */}
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(seed)}
                        disabled={busyId === seed.id}
                        aria-label={`Delete source ${displaySeedTerm(seed.term, seed.kind)}`}
                        title="Delete this source"
                        data-testid="trends-seed-delete"
                        className="tr-icon-danger"
                        style={ICON_BUTTON}
                      >
                        <Trash2 size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => save(seed.id, { isActive: !seed.is_active },
                          seed.is_active ? "Source switched off" : "Source switched on")}
                        disabled={busyId === seed.id}
                        aria-label={`${seed.is_active ? "Switch off" : "Switch on"} ${displaySeedTerm(seed.term, seed.kind)}`}
                        aria-pressed={Boolean(seed.is_active)}
                        title={seed.is_active
                          ? "On — click to pause it. Paused sources are not scanned."
                          : "Paused — click to switch it on."}
                        data-testid="trends-seed-toggle"
                        style={{
                          background: "transparent", border: "none", cursor: "pointer",
                          color: seed.is_active ? "#10b981" : "#6b7280",
                          display: "flex", alignItems: "center", padding: "4px",
                        }}
                      >
                        {seed.is_active ? <ToggleRight size={22} /> : <ToggleLeft size={22} />}
                      </button>
                    </div>
                    {/* Counts span the full width under the term. */}
                    <div style={{ gridColumn: "1 / -1", minWidth: 0 }}>
                      <Counts counts={seed.counts} />
                    </div>
                  </>
                )}
              </div>
            );
          })}
          <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "4px" }}>
            Switch a source off to pause it, or delete it to remove it. Reels already found stay.
          </p>
        </div>
      )}

      {deleteTarget ? (
        <DeleteSourceDialog
          seed={deleteTarget}
          busy={busyId === deleteTarget.id}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={confirmDelete}
        />
      ) : null}
    </div>
    <TrendsCategoriesPanel categories={categories} onChange={setCategories} />
    </>
  );
}

/**
 * Confirm deleting one source.
 *
 * The body quotes the per-seed found count so the consequence is concrete, and the
 * confirm button names the action instead of a bare "OK".
 */
function DeleteSourceDialog({ seed, busy, onCancel, onConfirm }) {
  const { panelRef, onOverlayClick } = useConfirmDialog(true, onCancel);
  const found = Number(seed?.counts?.found || 0);
  const label = displaySeedTerm(seed?.term, seed?.kind);
  return (
    <div className="tr-confirm-overlay" role="presentation" onClick={onOverlayClick}>
      <div
        ref={panelRef}
        className="tr-confirm"
        role="dialog"
        aria-modal="true"
        aria-label="Delete this source"
        tabIndex={-1}
        data-testid="trends-seed-delete-dialog"
      >
        <h2>Delete this source?</h2>
        <p>
          <strong data-testid="trends-seed-delete-term">{label || "This source"}</strong>
          {" "}will no longer be searched. The{" "}
          {found === 1 ? "1 reel" : `${found} reels`} already found stay in Trends.
        </p>
        <div className="tr-confirm-actions">
          <button type="button" className="tr-btn tr-btn-ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="tr-btn tr-btn-danger"
            onClick={onConfirm}
            disabled={busy}
            data-testid="trends-seed-delete-confirm"
          >
            {busy ? "Deleting..." : "Delete source"}
          </button>
        </div>
      </div>
    </div>
  );
}
