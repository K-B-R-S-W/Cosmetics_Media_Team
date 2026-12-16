"use client";

import { BRAND } from "@/lib/brand";
import { useState } from "react";
import { Check, Pencil, Plus, ToggleLeft, ToggleRight, X } from "lucide-react";

import { keywordsToText, validateCategoryInput } from "@/lib/trends/categories.js";

const FIELD = {
  width: "100%",
  minWidth: 0,
  padding: "8px 10px",
  borderRadius: "6px",
  background: "rgba(0,0,0,0.3)",
  border: "1px solid var(--border-subtle)",
  color: "#fff",
  fontSize: "12px",
  fontFamily: "inherit",
};

const LABEL = {
  display: "block",
  fontSize: "10px",
  fontWeight: 700,
  letterSpacing: "0.05em",
  color: "var(--text-muted)",
  marginBottom: "4px",
};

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
};

const EMPTY_DRAFT = { label: "", include: "", exclude: "" };

/**
 * Settings -> Trends sources -> Categories.
 *
 * A category is a name plus keywords that belong to it and keywords that mean a reel
 * is NOT about it. The scan scores every reel against them, so a reel that matches
 * nothing is flagged low relevance instead of filling the grid. Categories are
 * switched off, never deleted: reels already tagged keep their category.
 */
export default function TrendsCategoriesPanel({ categories, onChange }) {
  const [editingSlug, setEditingSlug] = useState(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  function flash(message) {
    setNotice(message);
    setTimeout(() => setNotice(null), 4000);
  }

  async function send(method, payload, success) {
    setBusy(payload.slug || "new");
    setError(null);
    try {
      const response = await fetch("/api/trends/categories", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not save the category");
      flash(success);
      return body.category;
    } catch (err) {
      setError(err.message || "Could not save the category");
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function add() {
    const checked = validateCategoryInput(draft);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    const created = await send("POST", {
      label: checked.label,
      includeKeywords: checked.includeKeywords,
      excludeKeywords: checked.excludeKeywords,
    }, "Category added");
    if (created) {
      onChange([...categories, created]);
      setDraft(EMPTY_DRAFT);
      setAdding(false);
    }
  }

  async function saveEdit(category) {
    const checked = validateCategoryInput(draft);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    const saved = await send("PATCH", {
      slug: category.slug,
      label: checked.label,
      includeKeywords: checked.includeKeywords,
      excludeKeywords: checked.excludeKeywords,
    }, "Category updated");
    if (saved) {
      onChange(categories.map((cat) => (cat.slug === category.slug ? { ...cat, ...saved } : cat)));
      setEditingSlug(null);
    }
  }

  async function toggle(category) {
    const saved = await send("PATCH", {
      slug: category.slug,
      isActive: !category.is_active,
    }, category.is_active ? "Category switched off" : "Category switched on");
    if (saved) {
      onChange(categories.map((cat) => (cat.slug === category.slug ? { ...cat, ...saved } : cat)));
    }
  }

  return (
    <div
      data-testid="trends-categories-card"
      style={{
        marginTop: "18px",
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
          justifyContent: "space-between", alignItems: "center", marginBottom: "10px",
        }}
      >
        <div style={{ minWidth: 0, flex: "1 1 240px" }}>
          <h3 style={{ fontSize: "14px", fontWeight: 700, color: "#fff" }}>Categories</h3>
          <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "2px" }}>
            Keywords decide what counts as relevant to {BRAND.name}. A reel that matches none is
            flagged low relevance and hidden by default, never deleted.
          </p>
        </div>
        <button
          type="button"
          data-testid="trends-category-add"
          disabled={adding}
          onClick={() => {
            setAdding(true);
            setEditingSlug(null);
            setDraft(EMPTY_DRAFT);
            setError(null);
          }}
          style={{
            display: "flex", alignItems: "center", gap: "6px", padding: "7px 14px",
            borderRadius: "8px", background: "rgba(16, 185, 129, 0.12)",
            border: "1px solid rgba(16, 185, 129, 0.35)", color: "#10b981",
            fontSize: "12px", fontWeight: "700", whiteSpace: "nowrap",
            cursor: adding ? "not-allowed" : "pointer",
          }}
        >
          <Plus size={14} /> <span>Add category</span>
        </button>
      </div>

      {notice ? (
        <div
          role="status"
          data-testid="trends-category-notice"
          style={{
            marginBottom: "10px", padding: "8px 12px", borderRadius: "8px", fontSize: "12px",
            fontWeight: "600", color: "#10b981", background: "rgba(16, 185, 129, 0.1)",
            border: "1px solid rgba(16, 185, 129, 0.3)",
          }}
        >
          {notice}
        </div>
      ) : null}

      {error ? (
        <p
          role="alert"
          data-testid="trends-category-error"
          style={{ marginBottom: "10px", fontSize: "12px", fontWeight: "600", color: "#fca5a5" }}
        >
          {error}
        </p>
      ) : null}

      {adding ? (
        <CategoryForm
          testPrefix="trends-category-new"
          draft={draft}
          setDraft={setDraft}
          busy={busy === "new"}
          onSave={add}
          onCancel={() => { setAdding(false); setError(null); }}
          saveLabel="Add"
        />
      ) : null}

      {categories.length === 0 && !adding ? (
        <p
          data-testid="trends-category-empty"
          style={{
            padding: "20px", textAlign: "center", color: "var(--text-muted)", fontSize: "13px",
            borderRadius: "8px", border: "1px dashed var(--border-subtle)",
          }}
        >
          No categories yet. Add one so reels can be matched to it.
        </p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {categories.map((category) => (
            <div
              key={category.slug}
              data-testid="trends-category-row"
              style={{
                padding: "10px 12px", borderRadius: "8px",
                background: category.is_active ? "rgba(255,255,255,0.015)" : "rgba(255,255,255,0.005)",
                border: "1px solid var(--border-subtle)",
                opacity: category.is_active ? 1 : 0.6,
                minWidth: 0,
              }}
            >
              {editingSlug === category.slug ? (
                <CategoryForm
                  testPrefix="trends-category-edit"
                  draft={draft}
                  setDraft={setDraft}
                  busy={busy === category.slug}
                  onSave={() => saveEdit(category)}
                  onCancel={() => { setEditingSlug(null); setError(null); }}
                  saveLabel="Save"
                  bare
                />
              ) : (
                <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: "6px 10px" }}>
                  <div style={{ minWidth: 0 }}>
                    <span style={{ display: "block", fontSize: "12px", fontWeight: 600, color: "#fff" }}>
                      {category.label}
                    </span>
                    <span
                      style={{
                        display: "block", fontSize: "11px", color: "var(--text-muted)",
                        overflowWrap: "anywhere",
                      }}
                      data-testid="trends-category-keywords"
                    >
                      {keywordsToText(category.include_keywords) || "No keywords"}
                      {(category.exclude_keywords || []).length
                        ? ` · not: ${keywordsToText(category.exclude_keywords)}`
                        : ""}
                    </span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "2px" }}>
                    <button
                      type="button"
                      aria-label={`Edit ${category.label}`}
                      title="Edit this category"
                      data-testid="trends-category-edit"
                      style={ICON_BUTTON}
                      onClick={() => {
                        setEditingSlug(category.slug);
                        setAdding(false);
                        setError(null);
                        setDraft({
                          label: category.label,
                          include: keywordsToText(category.include_keywords),
                          exclude: keywordsToText(category.exclude_keywords),
                        });
                      }}
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      type="button"
                      aria-label={`${category.is_active ? "Switch off" : "Switch on"} ${category.label}`}
                      aria-pressed={Boolean(category.is_active)}
                      title={category.is_active ? "On — click to pause it." : "Paused — click to switch it on."}
                      data-testid="trends-category-toggle"
                      disabled={busy === category.slug}
                      onClick={() => toggle(category)}
                      style={{
                        background: "transparent", border: "none", cursor: "pointer", padding: "4px",
                        display: "flex", alignItems: "center",
                        color: category.is_active ? "#10b981" : "#6b7280",
                      }}
                    >
                      {category.is_active ? <ToggleRight size={22} /> : <ToggleLeft size={22} />}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function CategoryForm({ testPrefix, draft, setDraft, busy, onSave, onCancel, saveLabel, bare = false }) {
  return (
    <div
      data-testid={`${testPrefix}-form`}
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))",
        gap: "10px",
        alignItems: "start",
        ...(bare ? {} : {
          padding: "12px", marginBottom: "12px", borderRadius: "8px",
          background: "rgba(0,0,0,0.2)", border: "1px solid var(--border-subtle)",
        }),
      }}
    >
      <label>
        <span style={LABEL}>NAME</span>
        <input
          autoFocus
          value={draft.label}
          onChange={(event) => setDraft((prev) => ({ ...prev, label: event.target.value }))}
          maxLength={40}
          placeholder={BRAND.isDefault ? "e.g. Skincare skits" : "e.g. Product reviews"}
          data-testid={`${testPrefix}-label`}
          style={FIELD}
        />
      </label>
      <label>
        <span style={LABEL}>KEYWORDS THAT BELONG (comma separated)</span>
        <textarea
          value={draft.include}
          onChange={(event) => setDraft((prev) => ({ ...prev, include: event.target.value }))}
          rows={3}
          placeholder={BRAND.isDefault ? "skincare, serum, spf" : "review, unboxing, worth it"}
          data-testid={`${testPrefix}-include`}
          style={{ ...FIELD, resize: "vertical" }}
        />
      </label>
      <label>
        <span style={LABEL}>KEYWORDS THAT MEAN NOT THIS (optional)</span>
        <textarea
          value={draft.exclude}
          onChange={(event) => setDraft((prev) => ({ ...prev, exclude: event.target.value }))}
          rows={3}
          placeholder="candle, gaming"
          data-testid={`${testPrefix}-exclude`}
          style={{ ...FIELD, resize: "vertical" }}
        />
      </label>
      <div style={{ display: "flex", gap: "8px", gridColumn: "1 / -1" }}>
        <button
          type="button"
          onClick={onSave}
          disabled={busy}
          data-testid={`${testPrefix}-save`}
          style={{
            display: "flex", alignItems: "center", gap: "5px", padding: "8px 12px",
            borderRadius: "8px", background: "rgba(16,185,129,0.12)",
            border: "1px solid rgba(16,185,129,0.35)", color: "#10b981",
            fontSize: "12px", fontWeight: "700", cursor: "pointer",
          }}
        >
          <Check size={13} /> {busy ? "Saving..." : saveLabel}
        </button>
        <button
          type="button"
          onClick={onCancel}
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
  );
}
