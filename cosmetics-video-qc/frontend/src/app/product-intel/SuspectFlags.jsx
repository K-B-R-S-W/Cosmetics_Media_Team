"use client";

/** The warnings on one saved match. A warning only: the price stays as it is. */
export default function SuspectFlags({ flags }) {
  if (!flags?.length) return null;
  return (
    <span style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 3 }}>
      {flags.map((flag) => (
        <span
          key={flag.code}
          className="pi-tag pi-tag-warn"
          data-testid="suspect-flag"
          title={`Check that this is the same product: ${flag.label}`}
        >
          {flag.label}
        </span>
      ))}
    </span>
  );
}
