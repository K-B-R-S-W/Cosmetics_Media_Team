"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Pencil, Plus, RotateCcw, ToggleLeft, ToggleRight, X } from "lucide-react";

import {
  SEED_KINDS,
  SEED_KIND_LABELS,
  displaySeedTerm,
  validateSeed,
} from "@/lib/trends/seeds.js";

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
  const [draft, setDraft] = useState({ term: "", kind: "search" });
  const [adding, setAdding] = useState(false);
  const [newSeed, setNewSeed] = useState({ term: "", kind: "search" });
  const [formError, setFormError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/trends/seeds", { cache: "no-store" });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not load the Trend sources");
      setSeeds(Array.isArray(body.seeds) ? body.seeds : []);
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

  async function addSeed() {
    const checked = validateSeed(newSeed);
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
        body: JSON.stringify({ term: checked.term, kind: newSeed.kind }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not add the source");
      setSeeds((prev) => [...prev, body.seed]);
      setNewSeed({ term: "", kind: "search" });
      setAdding(false);
      flash("Source added");
    } catch (err) {
      setFormError(err.message || "Could not add the source");
    } finally {
      setBusyId(null);
    }
  }

  async function saveEdit(seed) {
    const checked = validateSeed(draft);
    if (!checked.ok) {
      setFormError(checked.error);
      return;
    }
    const saved = await save(seed.id, { term: checked.term, kind: draft.kind }, "Source updated");
    if (saved) setEditingId(null);
  }

  const activeCount = seeds.filter((seed) => seed.is_active).length;

  return (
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
          style={{ marginBottom: "10px", fontSize: "12px", fontWeight: "600", color: "#fca5a5" }}
        >
          {formError}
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
            <span style={LABEL}>SEARCH TERM</span>
            <input
              autoFocus
              value={newSeed.term}
              onChange={(event) => setNewSeed((prev) => ({ ...prev, term: event.target.value }))}
              onKeyDown={(event) => { if (event.key === "Enter") addSeed(); }}
              placeholder="e.g. makeup counter skit"
              maxLength={80}
              data-testid="trends-seed-new-term"
              style={FIELD}
            />
          </label>
          <label>
            <span style={LABEL}>KIND</span>
            <select
              value={newSeed.kind}
              onChange={(event) => setNewSeed((prev) => ({ ...prev, kind: event.target.value }))}
              data-testid="trends-seed-new-kind"
              style={FIELD}
            >
              {SEED_KINDS.map((kind) => (
                <option key={kind} value={kind}>{SEED_KIND_LABELS[kind]}</option>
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
      ) : seeds.length === 0 ? (
        <p
          data-testid="trends-seed-empty"
          style={{
            padding: "24px", textAlign: "center", color: "var(--text-muted)",
            fontSize: "13px", borderRadius: "8px", border: "1px dashed var(--border-subtle)",
          }}
        >
          No Trend sources yet. Add a search term; a scan runs every source that is on.
        </p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {seeds.map((seed) => {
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
                      <span style={LABEL}>SEARCH TERM</span>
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
                    </label>
                    <label>
                      <span style={LABEL}>KIND</span>
                      <select
                        value={draft.kind}
                        onChange={(event) => setDraft((prev) => ({ ...prev, kind: event.target.value }))}
                        data-testid="trends-seed-edit-kind"
                        style={FIELD}
                      >
                        {SEED_KINDS.map((kind) => (
                          <option key={kind} value={kind}>{SEED_KIND_LABELS[kind]}</option>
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
                        title={displaySeedTerm(seed.term, seed.kind)}
                        style={{
                          display: "block", fontSize: "12px", fontWeight: "600", color: "#fff",
                          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                        }}
                      >
                        {displaySeedTerm(seed.term, seed.kind)}
                      </span>
                      <span style={{ display: "block", fontSize: "11px", color: "var(--text-muted)" }}>
                        {SEED_KIND_LABELS[seed.kind] || seed.kind}
                      </span>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(seed.id);
                          setDraft({ term: seed.term, kind: seed.kind });
                          setFormError(null);
                        }}
                        aria-label={`Edit ${displaySeedTerm(seed.term, seed.kind)}`}
                        data-testid="trends-seed-edit"
                        style={{
                          display: "flex", alignItems: "center", padding: "5px",
                          background: "transparent", border: "none",
                          color: "var(--text-muted)", cursor: "pointer",
                        }}
                      >
                        <Pencil size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => save(seed.id, { isActive: !seed.is_active },
                          seed.is_active ? "Source switched off" : "Source switched on")}
                        disabled={busyId === seed.id}
                        aria-label={`${seed.is_active ? "Switch off" : "Switch on"} ${displaySeedTerm(seed.term, seed.kind)}`}
                        aria-pressed={Boolean(seed.is_active)}
                        title={seed.is_active
                          ? "On — click to switch off. Sources are never deleted."
                          : "Off — click to switch on."}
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
            Sources are switched off, never deleted: the reels they found keep pointing at the term.
          </p>
        </div>
      )}
    </div>
  );
}
