"use client";

const bar = {
  background: "linear-gradient(90deg, rgba(148,163,184,0.10), rgba(148,163,184,0.22), rgba(148,163,184,0.10))",
  borderRadius: 6,
};

export default function Skeleton({ rows = 6, testId = "tab-skeleton" }) {
  return (
    <div data-testid={testId} aria-busy="true" aria-live="polite" style={{ marginTop: 14, display: "grid", gap: 8 }}>
      <span className="sr-only" style={{ position: "absolute", left: -9999 }}>Loading…</span>
      <div style={{ height: 34, ...bar, width: "45%" }} />
      <div style={{ height: 52, ...bar, width: "100%" }} />
      {Array.from({ length: rows }).map((_, index) => (
        <div key={index} style={{ height: 40, ...bar, width: `${100 - (index % 3) * 6}%`, opacity: 1 - index * 0.05 }} />
      ))}
    </div>
  );
}
