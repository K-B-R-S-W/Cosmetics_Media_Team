/**
 * "Reference only": a Non-direct competitor is shown but never counted (no rank, no
 * average, no verdict). One small tag, used wherever its name is listed.
 */
export default function ReferenceOnlyTag({ show, compact = false }) {
  if (!show) return null;
  return (
    <span
      data-testid="reference-only-tag"
      title="Shown for reference. Not counted in ranks, averages, verdicts or reports."
      style={{
        display: "inline-block", marginLeft: "6px", padding: "1px 7px", borderRadius: "999px",
        border: "1px solid rgba(251,191,36,0.45)", color: "#fbbf24", background: "rgba(251,191,36,0.10)",
        fontSize: "10px", fontWeight: 700, letterSpacing: "0.3px", whiteSpace: "nowrap", verticalAlign: "middle", flexShrink: 0,
      }}
    >
      {compact ? "Ref" : "Reference only"}
    </span>
  );
}
