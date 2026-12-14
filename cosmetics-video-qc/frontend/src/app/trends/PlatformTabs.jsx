"use client";

import {
  PLATFORMS,
  PLATFORM_LABELS,
  SCANNABLE_PLATFORMS,
} from "@/lib/trends/constants.js";

/**
 * One tab per platform, each with its own reel count. Instagram and Facebook are
 * shown but switched off ("Soon"): they exist so the team can see where this is
 * going, but nothing can be scanned for them yet, so they cannot be selected.
 *
 * Arrow keys move between the enabled tabs only.
 */
export default function PlatformTabs({ active, counts = {}, onChange, includeAll = false }) {
  const enabled = [
    ...(includeAll ? ["all"] : []),
    ...PLATFORMS.filter((id) => SCANNABLE_PLATFORMS.includes(id)),
  ];

  function handleKeyDown(event) {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const index = enabled.indexOf(active);
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const next = enabled[(index + delta + enabled.length) % enabled.length];
    onChange(next);
    event.currentTarget.querySelector(`[data-platform-tab="${next}"]`)?.focus();
  }

  return (
    <div
      className="tr-platform-tabs"
      role="tablist"
      aria-label="Platforms"
      onKeyDown={handleKeyDown}
      data-testid="trends-platform-tabs"
    >
      {includeAll ? (
        <button
          type="button"
          role="tab"
          aria-selected={active === "all"}
          tabIndex={active === "all" ? 0 : -1}
          data-platform-tab="all"
          className="tr-platform-tab"
          onClick={() => onChange("all")}
          data-testid="trends-platform-tab-all"
        >
          <span>All platforms</span>
          <span className="tr-platform-count" data-testid="trends-platform-count-all">
            {Number(counts.all) || 0}
          </span>
        </button>
      ) : null}
      {PLATFORMS.map((id) => {
        const available = SCANNABLE_PLATFORMS.includes(id);
        const selected = active === id;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-disabled={available ? undefined : true}
            disabled={!available}
            tabIndex={selected ? 0 : -1}
            data-platform-tab={id}
            data-platform={id}
            className="tr-platform-tab"
            onClick={() => available && onChange(id)}
            title={available ? undefined : `${PLATFORM_LABELS[id]} is coming in the next phase`}
            data-testid={`trends-platform-tab-${id}`}
          >
            <span className="tr-platform-dot" aria-hidden="true" />
            <span>{PLATFORM_LABELS[id]}</span>
            {available ? (
              <span className="tr-platform-count" data-testid={`trends-platform-count-${id}`}>
                {Number(counts[id]) || 0}
              </span>
            ) : (
              <span className="tr-platform-soon">Soon</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
