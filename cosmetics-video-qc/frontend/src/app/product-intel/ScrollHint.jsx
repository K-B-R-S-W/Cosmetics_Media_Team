"use client";

/** A quiet "scroll sideways" affordance for a table that overflows. */
export default function ScrollHint({ label = "Scroll to see more" }) {
  return (
    <div
      data-testid="scroll-hint"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        marginTop: 6,
        fontSize: 10,
        color: "var(--text-muted)",
      }}
    >
      <span aria-hidden="true">↔</span>
      <span>{label}</span>
    </div>
  );
}
