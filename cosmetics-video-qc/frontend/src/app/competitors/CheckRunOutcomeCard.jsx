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
import { checkRunOutcomeModel } from "@/lib/checkRunProgress";
import CheckRunDetailsDialog from "./CheckRunDetailsDialog";

const ICONS = {
  alert: AlertTriangle,
  check: CheckCircle2,
  clock: Clock,
  slash: Ban,
};

export default function CheckRunOutcomeCard({
  run,
  reportId = null,
  message = null,
  error = false,
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const storage = typeof window === "undefined" ? null : window.sessionStorage;
  const dismissKey = dismissKeyFor({
    runId: run?.id,
    finishedAt: run?.finished_at,
    message,
  });
  const [closed, setClosed] = useState(() => isDismissed(storage, "check", dismissKey));

  useEffect(() => {
    setClosed(isDismissed(storage, "check", dismissKey));
  }, [storage, dismissKey]);

  const dismiss = useCallback(() => {
    setClosed(true);
    setDetailsOpen(false);
    writeDismissed(storage, "check", dismissKey);
  }, [storage, dismissKey]);

  const outcome = checkRunOutcomeModel(run, { reportId, message, error });
  if (!outcome || closed) return null;

  const Icon = ICONS[outcome.icon] || AlertTriangle;
  const role = outcome.tone === "failed" ? "alert" : "status";

  return (
    <>
      <section
        className="tr-outcome-card"
        data-tone={outcome.tone}
        role={role}
        data-testid="check-message"
        aria-live={role === "alert" ? "assertive" : "polite"}
        style={{ marginBottom: "14px" }}
      >
        <div className="tr-outcome-main">
          <span className="tr-outcome-icon" aria-hidden="true">
            <Icon size={18} />
          </span>

          <div className="tr-outcome-copy">
            <h2 className="tr-outcome-title" data-testid="check-outcome-title">
              {outcome.title}
            </h2>
            <p className="tr-outcome-sentence" data-testid="check-outcome-sentence">
              {outcome.sentence}
            </p>
            {outcome.chips.length > 0 && (
              <div className="tr-outcome-chips" data-testid="check-outcome-chips">
                {outcome.chips.map((chip) => (
                  <span key={chip} className="tr-outcome-chip">{chip}</span>
                ))}
              </div>
            )}
          </div>

          <div className="tr-outcome-actions">
            {outcome.reportId && (
              <a
                href={`/competitors/report/${outcome.reportId}`}
                className="tr-btn tr-btn-primary"
                data-testid="check-outcome-report"
              >
                View report →
              </a>
            )}
            {outcome.hasDetails && (
              <button
                type="button"
                className="tr-btn tr-btn-ghost"
                onClick={() => setDetailsOpen(true)}
                aria-expanded={detailsOpen}
                aria-haspopup="dialog"
                data-testid="check-details-toggle"
              >
                <ListChecks size={14} aria-hidden="true" />
                View details
              </button>
            )}
            <button
              type="button"
              className="tr-btn tr-btn-ghost tr-outcome-dismiss"
              onClick={dismiss}
              aria-label="Dismiss"
              title="Dismiss"
              data-testid="check-outcome-dismiss"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>

      <CheckRunDetailsDialog
        open={detailsOpen}
        onClose={() => setDetailsOpen(false)}
        outcome={outcome}
      />
    </>
  );
}
