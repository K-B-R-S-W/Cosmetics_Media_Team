"use client";

import { SHORTLIST_KIND_MUSIC, SHORTLIST_KIND_REELS } from "@/lib/trends/constants.js";

const KINDS = [
  { id: SHORTLIST_KIND_REELS, label: "Reels" },
  { id: SHORTLIST_KIND_MUSIC, label: "Music" },
];

/** Reels | Music inside the Shortlist tab, each with its own count. */
export default function ShortlistKindTabs({ active, counts = {}, onChange }) {
  function onKeyDown(event) {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const next = active === SHORTLIST_KIND_REELS ? SHORTLIST_KIND_MUSIC : SHORTLIST_KIND_REELS;
    onChange(next);
    event.currentTarget.querySelector(`[data-kind-tab="${next}"]`)?.focus();
  }
  return (
    <div className="tr-platform-tabs" role="tablist" aria-label="Shortlist type" onKeyDown={onKeyDown} data-testid="shortlist-kind-tabs">
      {KINDS.map((kind) => (
        <button
          key={kind.id}
          type="button"
          role="tab"
          aria-selected={active === kind.id}
          tabIndex={active === kind.id ? 0 : -1}
          data-kind-tab={kind.id}
          className="tr-platform-tab"
          onClick={() => onChange(kind.id)}
          data-testid={`shortlist-kind-${kind.id}`}
        >
          <span>{kind.label}</span>
          {counts[kind.id] !== undefined ? (
            <span className="tr-platform-count" data-testid={`shortlist-kind-count-${kind.id}`}>
              {Number(counts[kind.id]) || 0}
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
}
