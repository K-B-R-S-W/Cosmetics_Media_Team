"use client";

import { createPortal } from "react-dom";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import {
  filterOptions,
  isAllSelected,
  selectedCount,
  selectedIds,
  selectionLabel,
  showSearch,
  toggleAll,
  toggleSelection,
} from "@/lib/competitorPicker";

/**
 * The themed multi-select popover that replaces the native <select> (P4.1 A2
 * follow-up). "All competitors" is the default, one or several can be ticked, the list
 * scrolls inside a max height, a search box appears when there are more than 8 entries,
 * and the trigger shows the count. Keyboard: Enter/Space opens, Esc closes, Arrow keys
 * move the highlight, Enter/Space ticks, Tab leaves the popover.
 */
export default function CompetitorPicker({
  options = [],
  selection,
  onChange,
  label = "Competitors",
  compact = false,
  countUnit = "ad",
}) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState(null);
  const popoverRef = useRef(null);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const rootRef = useRef(null);

  const visible = useMemo(() => filterOptions(options, query), [options, query]);
  const count = selectedCount(selection, options);
  const picked = new Set(selectedIds(selection, options));

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      const insideTrigger = rootRef.current && rootRef.current.contains(event.target);
      const insidePopover = popoverRef.current && popoverRef.current.contains(event.target);
      if (!insideTrigger && !insidePopover) setOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const tick = (id) => onChange(toggleSelection(selection, id, options));

  const onListKeyDown = (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlight((value) => (visible.length ? (value + 1) % visible.length : 0));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlight((value) => (visible.length ? (value - 1 + visible.length) % visible.length : 0));
    } else if (event.key === "Enter" || event.key === " ") {
      const option = visible[highlight];
      if (option) {
        event.preventDefault();
        tick(option.id);
      }
    }
  };

  return (
    <div ref={rootRef} style={{ position: "relative" }}>
      <button
        type="button"
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const top = Math.round(rect.bottom + 6);
          const right = Math.round(window.innerWidth - rect.right);
          // The search box, header and padding need about 120px around the list. Open
          // downward when there is room; otherwise open upward if that side has more,
          // and cap the list to the room so a low button never pushes it off-screen.
          const below = window.innerHeight - top;
          const above = rect.top - 6;
          if (below < 300 && above > below) {
            setAnchor({
              bottom: Math.round(window.innerHeight - rect.top + 6),
              right,
              listMax: Math.max(100, Math.min(260, above - 120)),
            });
          } else {
            setAnchor({ top, right, listMax: Math.max(100, Math.min(260, below - 120)) });
          }
          setOpen((value) => !value);
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}: ${selectionLabel(selection, options)}`}
        title={selectionLabel(selection, options)}
        style={{
          display: "flex", alignItems: "center", gap: "8px",
          padding: compact ? "6px 10px" : "8px 12px", borderRadius: "8px",
          fontSize: "12px", fontWeight: "600", color: "#fff", cursor: "pointer",
          background: "rgba(0,0,0,0.35)", border: "1px solid var(--border-subtle)",
          maxWidth: compact ? "220px" : "260px",
        }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {selectionLabel(selection, options)}
        </span>
        <span style={{
          fontSize: "10px", fontWeight: "800", padding: "1px 6px", borderRadius: "999px",
          background: "rgba(56,189,248,0.18)", color: "#7dd3fc",
        }}>
          {count}
        </span>
        <ChevronDown size={13} color="var(--text-muted)" />
      </button>
      {open && createPortal(
        <PopoverBody
          options={options}
          visible={visible}
          query={query}
          setQuery={setQuery}
          highlight={highlight}
          setHighlight={setHighlight}
          count={count}
          selection={selection}
          picked={picked}
          onChange={onChange}
          tick={tick}
          onListKeyDown={onListKeyDown}
          label={label}
          countUnit={countUnit}
          anchor={anchor}
          popoverRef={popoverRef}
        />, document.body)}
    </div>
  );
}

function PopoverBody({
  options, visible, query, setQuery, highlight, setHighlight, count,
  selection, picked, onChange, tick, onListKeyDown, label, countUnit = "ad", anchor, popoverRef,
}) {
  return (
    <div
      ref={popoverRef}
      role="listbox"
      aria-multiselectable="true"
      aria-label={label}
      tabIndex={-1}
      onKeyDown={onListKeyDown}
      style={{
        position: "fixed", zIndex: 1000,
        ...(anchor?.bottom !== undefined ? { bottom: anchor.bottom } : { top: anchor?.top ?? 120 }),
        right: anchor?.right ?? 16, marginTop: 0,
        // P4.2 STEP 3: never wider than the screen, even at 390px.
        width: "min(300px, calc(100vw - 24px))",
        maxWidth: "calc(100vw - 24px)",
        background: "rgba(11,14,20,0.99)", border: "1px solid var(--border-subtle)",
        borderRadius: "10px", boxShadow: "0 18px 40px rgba(0,0,0,0.55)", padding: "8px",
      }}
    >
      {showSearch(options) && (
        <div style={{
          display: "flex", alignItems: "center", gap: "6px", padding: "4px 6px",
          marginBottom: "6px", border: "1px solid var(--border-subtle)", borderRadius: "8px",
        }}>
          <Search size={12} color="var(--text-muted)" />
          <input
            value={query}
            onChange={(event) => { setQuery(event.target.value); setHighlight(0); }}
            placeholder="Search competitors"
            aria-label="Search competitors"
            style={{ flex: 1, background: "transparent", border: "none", outline: "none", color: "#fff", fontSize: "12px" }}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search"
              style={{ background: "transparent", border: "none", color: "var(--text-muted)", cursor: "pointer", display: "flex" }}
            >
              <X size={12} />
            </button>
          )}
        </div>
      )}

      <div style={{ display: "flex", justifyContent: "space-between", gap: "6px", marginBottom: "6px" }}>
        <button
          type="button"
          onClick={() => onChange(toggleAll(selection, options))}
          style={{ background: "transparent", border: "none", color: "#7dd3fc", fontSize: "11px", fontWeight: "700", cursor: "pointer", padding: "2px 4px" }}
        >
          {isAllSelected(selection) ? "Clear" : "Select all"}
        </button>
        <span style={{ fontSize: "10px", color: "var(--text-muted)", alignSelf: "center" }}>
          {count} of {options.length}
        </span>
      </div>

      <div style={{ maxHeight: `${anchor?.listMax ?? 260}px`, overflowY: "auto" }}>
        {visible.length === 0 && (
          <div style={{ fontSize: "11px", color: "var(--text-muted)", padding: "8px 6px" }}>No competitor matches</div>
        )}
        {visible.map((option, index) => {
          const checked = isAllSelected(selection) || picked.has(String(option.id));
          return (
            <button
              key={option.id}
              type="button"
              role="option"
              data-name={option.name}
              aria-selected={checked}
              onClick={() => tick(option.id)}
              onMouseEnter={() => setHighlight(index)}
              style={{
                width: "100%", display: "flex", alignItems: "center", gap: "8px",
                padding: "6px 6px", borderRadius: "6px", cursor: "pointer", textAlign: "left",
                background: index === highlight ? "rgba(56,189,248,0.12)" : "transparent",
                border: "none", color: "#fff", fontSize: "12px",
              }}
            >
              <span style={{
                width: "14px", height: "14px", borderRadius: "4px", flexShrink: 0,
                border: `1px solid ${checked ? "#38bdf8" : "var(--border-subtle)"}`,
                background: checked ? "rgba(56,189,248,0.25)" : "transparent",
                display: "grid", placeItems: "center",
              }}>
                {checked && <Check size={10} color="#7dd3fc" />}
              </span>
              <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {option.name}
              </span>
              {option.own && (
                <span data-testid="picker-own-badge" style={{ fontSize: "9px", fontWeight: "800", padding: "1px 6px", borderRadius: "999px", background: "rgba(var(--accent-rgb),0.16)", color: "var(--accent-soft)", border: "1px solid rgba(var(--accent-rgb),0.35)", flexShrink: 0 }}>Our brand</span>
              )}
              {/* P4.2 STEP 3: how many ads this brand has in the current view. */}
              {Number(option.ads) > 0 && (
                <span
                  title={`${option.ads} ${countUnit}${Number(option.ads) === 1 ? "" : "s"}`}
                  style={{
                    fontSize: "10px", fontWeight: "800", padding: "1px 6px", borderRadius: "999px",
                    background: "rgba(56,189,248,0.15)", color: "#7dd3fc",
                    border: "1px solid rgba(56,189,248,0.3)",
                  }}
                >
                  {option.ads}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

