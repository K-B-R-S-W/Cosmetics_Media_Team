"use client";

import { useState } from "react";
import DismissibleNotice from "./DismissibleNotice";
import { dismissKeyFor } from "@/lib/bannerDismissal";
import { redactLinks, scanDetailLines, scanResultSummary } from "@/lib/competitorPosts";

const TONES = {
  green: {
    background: "rgba(16,185,129,0.10)",
    border: "1px solid rgba(16,185,129,0.35)",
    color: "#6ee7b7",
  },
  amber: {
    background: "rgba(245,158,11,0.10)",
    border: "1px solid rgba(245,158,11,0.35)",
    color: "#fcd34d",
  },
  neutral: {
    background: "rgba(148,163,184,0.10)",
    border: "1px solid rgba(148,163,184,0.35)",
    color: "#cbd5e1",
  },
};

export default function ScanResultBanner({ scan }) {
  const [showDetails, setShowDetails] = useState(false);
  if (!scan || !Array.isArray(scan.results) || scan.results.length === 0) return null;

  const summary = scanResultSummary(scan);
  const lines = scanDetailLines(scan);
  if (scan.error && !lines.some((line) => line.includes(redactLinks(scan.error)))) {
    lines.push(redactLinks(scan.error));
  }

  return (
    <DismissibleNotice
      kind="scan"
      testId="scan-summary"
      dismissKey={dismissKeyFor({ runId: scan.runId, finishedAt: scan.finishedAt })}
      style={{ ...TONES[summary.tone], marginBottom: "16px" }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" }}>
        <strong data-testid="scan-summary-line" data-tone={summary.tone}>
          {summary.text}
        </strong>
        {lines.length > 0 && (
          <button
            type="button"
            onClick={() => setShowDetails((value) => !value)}
            data-testid="scan-details-toggle"
            aria-expanded={showDetails}
            style={{
              background: "transparent",
              border: 0,
              padding: 0,
              color: "inherit",
              font: "inherit",
              fontWeight: "700",
              textDecoration: "underline",
              cursor: "pointer",
            }}
          >
            {showDetails ? "Hide details" : "Details"}
          </button>
        )}
      </div>
      {showDetails && (
        <ul data-testid="scan-details" style={{ margin: "10px 0 0", paddingLeft: "16px", lineHeight: 1.6 }}>
          {lines.map((line, index) => (
            <li key={`${index}-${line}`}>{line}</li>
          ))}
        </ul>
      )}
    </DismissibleNotice>
  );
}
