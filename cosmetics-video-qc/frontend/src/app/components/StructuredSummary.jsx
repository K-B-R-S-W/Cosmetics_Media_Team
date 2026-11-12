"use client";

import { parseSummaryRows } from "@/lib/summaryText";

export default function StructuredSummary({ text, testId = "prediction-summary", style = null }) {
  const rows = parseSummaryRows(text);
  if (rows.length === 0) return null;

  if (rows.length === 1 && !rows[0].label) {
    return (
      <p
        data-testid={testId}
        style={{ fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.45, ...style }}
      >
        {rows[0].text}
      </p>
    );
  }

  return (
    <div
      data-testid={testId}
      style={{ fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.45, ...style }}
    >
      {rows.map((row, index) => (
        <div key={`${index}-${row.label || "line"}`} data-testid="summary-row" style={{ marginTop: index === 0 ? 0 : "6px" }}>
          {row.label && <span style={{ fontWeight: 700, color: "#fff" }}>{row.label}</span>}
          {row.label && row.text ? ": " : ""}
          {row.text && <span>{row.text}</span>}
        </div>
      ))}
    </div>
  );
}
