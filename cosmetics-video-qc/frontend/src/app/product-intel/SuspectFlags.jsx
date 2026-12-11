"use client";

/** The warnings on one saved match. A warning only: the price stays as it is. */
export default function SuspectFlags({ flags, max }) {
  if (!flags?.length) return null;
  const shown = max ? flags.slice(0, max) : flags;
  const rest = flags.slice(shown.length).map((flag) => flag.label).join(", ");
  return (
    <span style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 3 }}>
      {shown.map((flag) => (
        <span
          key={flag.code}
          className="pi-tag pi-tag-warn"
          data-testid="suspect-flag"
          title={`Check that this is the same product: ${flag.label}`}
        >
          {flag.label}
        </span>
      ))}
      {rest ? (
        <span className="pi-tag pi-tag-warn" data-testid="suspect-flag-more" tabIndex={0} title={rest} aria-label={`More warnings: ${rest}`}>
          +{flags.length - shown.length}
        </span>
      ) : null}
    </span>
  );
}
