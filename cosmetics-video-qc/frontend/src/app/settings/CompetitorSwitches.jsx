"use client";

/**
 * Per-competitor visibility switches, shown under each Tracked Competitors row.
 *
 *   Non-direct (show only) ON -> the competitor is shown and scanned but never used in a
 *                                rank, average, benchmark, verdict or price position.
 *   Social / Ads / Product Intel OFF -> that section's data for this competitor is hidden
 *                                everywhere (and excluded from calculations). Data is kept.
 *
 * A missing value (a row saved before migration 072) means "direct, all sections on".
 */

const CHIPS = [
  {
    key: "is_direct",
    short: "nondirect",
    label: "Non-direct (show only)",
    inverted: true,
    help: "On: shown for reference only. It is never used in any ranking, average, benchmark, verdict or price calculation.",
  },
  { key: "show_social", short: "social", label: "Social", help: "Off: hide this competitor's posts, reels and social numbers everywhere." },
  { key: "show_ads", short: "ads", label: "Ads", help: "Off: hide this competitor's ads everywhere." },
  { key: "show_product_intel", short: "pi", label: "Product Intel", help: "Off: hide this competitor's store prices and stop scanning its store." },
];

function chipState(comp, chip) {
  const raw = comp?.[chip.key] !== false; // true when undefined
  // The non-direct chip is "on" when the competitor is NOT direct.
  return chip.inverted ? !raw : raw;
}

export default function CompetitorSwitches({ comp, idx, onChange, disabled = false }) {
  const name = comp?.name || `Row ${idx + 1}`;
  return (
    <div
      data-testid={`competitor-switches-${idx}`}
      role="group"
      aria-label={`${name} visibility`}
      style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px", padding: "0 4px 6px" }}
    >
      <span style={{ fontSize: "11px", fontWeight: 700, color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: "0.5px", marginRight: "2px" }}>
        Show
      </span>
      {CHIPS.map((chip) => {
        const on = chipState(comp, chip);
        const amber = chip.inverted;
        const colour = amber ? "#f59e0b" : "#10b981";
        return (
          <button
            key={chip.key}
            type="button"
            disabled={disabled}
            onClick={() => onChange({ [chip.key]: chip.inverted ? (on ? true : false) : !on })}
            aria-pressed={on}
            aria-label={`${name} ${chip.label}`}
            title={chip.help}
            data-testid={`competitor-switch-${chip.short}-${idx}`}
            style={{
              display: "inline-flex", alignItems: "center", gap: "6px",
              minHeight: "32px", padding: "4px 12px", borderRadius: "999px", fontSize: "12px", fontWeight: 700,
              cursor: disabled ? "not-allowed" : "pointer", whiteSpace: "nowrap",
              border: `1px solid ${on ? `${colour}66` : "rgba(154,163,181,0.35)"}`,
              background: on ? `${colour}1f` : "rgba(255,255,255,0.03)",
              color: on ? colour : "#9aa3b5",
              transition: "all 0.15s ease",
            }}
          >
            {/* Shape, not only colour: a tick when on, an empty ring when off. */}
            <span
              aria-hidden="true"
              style={{
                width: "12px", height: "12px", borderRadius: "50%", display: "inline-flex",
                alignItems: "center", justifyContent: "center", fontSize: "9px", lineHeight: 1,
                background: on ? colour : "transparent",
                border: `1.5px solid ${on ? colour : "#9aa3b5"}`,
                color: "#0b0b10",
              }}
            >
              {on ? "✓" : ""}
            </span>
            {chip.label}
          </button>
        );
      })}
    </div>
  );
}
