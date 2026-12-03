"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  ListChecks,
  X,
} from "lucide-react";

import { dismissKeyFor, isDismissed, writeDismissed } from "@/lib/bannerDismissal";
import { competitorScanOutcome } from "@/lib/competitorScanDetails";
import ScanDetailsDialog from "./ScanDetailsDialog";

const ICONS = {
  alert: AlertTriangle,
  check: CheckCircle2,
  clock: Clock,
  slash: Ban,
};

export default function ScanOutcomeCardCompetitors({ scan }) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const storage = typeof window === "undefined" ? null : window.sessionStorage;
  const dismissKey = dismissKeyFor({ runId: scan?.runId, finishedAt: scan?.finishedAt });
  const [closed, setClosed] = useState(() => isDismissed(storage, "scan", dismissKey));

  useEffect(() => {
    setClosed(isDismissed(storage, "scan", dismissKey));
  }, [storage, dismissKey]);

  const dismiss = useCallback(() => {
    setClosed(true);
    setDetailsOpen(false);
    writeDismissed(storage, "scan", dismissKey);
  }, [storage, dismissKey]);

  const outcome = competitorScanOutcome(scan);
  if (!outcome || closed) return null;

  const Icon = ICONS[outcome.icon] || AlertTriangle;
  const role = outcome.cardTone === "failed" ? "alert" : "status";

  return (
    <>
      <section
        className="tr-outcome-card"
        data-tone={outcome.cardTone}
        role={role}
        data-testid="scan-summary"
        aria-live={role === "alert" ? "assertive" : "polite"}
        style={{ marginBottom: "16px" }}
      >
        <div className="tr-outcome-main">
          <span className="tr-outcome-icon" aria-hidden="true">
            <Icon size={18} />
          </span>

          <div className="tr-outcome-copy">
            <h2 className="tr-outcome-title" data-testid="scan-summary-title">
              {outcome.title}
            </h2>
            <p
              className="tr-outcome-sentence"
              data-testid="scan-summary-line"
              data-tone={outcome.legacyTone}
            >
              {outcome.sentence}
            </p>
            {outcome.chips.length > 0 && (
              <div className="tr-outcome-chips" data-testid="scan-summary-chips">
                {outcome.chips.map((chip) => (
                  <span key={chip} className="tr-outcome-chip">{chip}</span>
                ))}
              </div>
            )}
          </div>

          <div className="tr-outcome-actions">
            <button
              type="button"
              className="tr-btn tr-btn-ghost"
              onClick={() => setDetailsOpen(true)}
              aria-expanded={detailsOpen}
              aria-haspopup="dialog"
              data-testid="scan-details-toggle"
            >
              <ListChecks size={14} aria-hidden="true" />
              View details
            </button>
            <button
              type="button"
              className="tr-btn tr-btn-ghost tr-outcome-dismiss"
              onClick={dismiss}
              aria-label="Dismiss"
              title="Dismiss"
              data-testid="scan-summary-dismiss"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>

      <ScanDetailsDialog
        open={detailsOpen}
        onClose={() => setDetailsOpen(false)}
        scan={scan}
        outcome={outcome}
      />
    </>
  );
}
