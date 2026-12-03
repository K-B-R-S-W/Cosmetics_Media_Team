"use client";

import { useId, useState } from "react";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  RotateCcw,
  X,
} from "lucide-react";

const ICONS = {
  alert: AlertTriangle,
  check: CheckCircle2,
  clock: Clock,
  slash: Ban,
};

/**
 * The finished-scan card.
 *
 * Same frame, radius and padding as ScanProgressCard: a tinted icon circle, one
 * human sentence, optional chips, and the actions on the right. The raw technical
 * text only appears behind Details, so a failed scan never leads with an Apify
 * stack-trace sentence.
 */
export default function ScanOutcomeCard({
  outcome,
  onDismiss,
  onRetry = null,
  retryDisabled = false,
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const detailsId = useId();

  if (!outcome) return null;

  const Icon = ICONS[outcome.icon] || AlertTriangle;
  const role = outcome.tone === "failed" ? "alert" : "status";
  const hasDetails = Boolean(outcome.raw);

  async function copyRaw() {
    try {
      await navigator.clipboard?.writeText(outcome.raw || "");
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard permission is optional; the raw text is still visible.
    }
  }

  return (
    <section
      className="tr-outcome-card"
      data-tone={outcome.tone}
      role={role}
      data-testid="trends-scan-outcome"
      aria-live={role === "alert" ? "assertive" : "polite"}
    >
      <div className="tr-outcome-main">
        <span className="tr-outcome-icon" aria-hidden="true">
          <Icon size={18} />
        </span>

        <div className="tr-outcome-copy">
          <h2 className="tr-outcome-title" data-testid="trends-scan-outcome-title">
            {outcome.title}
          </h2>
          <p className="tr-outcome-sentence" data-testid="trends-scan-outcome-sentence">
            {outcome.sentence}
          </p>
          {outcome.chips?.length ? (
            <div className="tr-outcome-chips" data-testid="trends-scan-outcome-chips">
              {outcome.chips.map((chip) => (
                <span key={chip} className="tr-outcome-chip">{chip}</span>
              ))}
            </div>
          ) : null}
        </div>

        <div className="tr-outcome-actions">
          {outcome.canRetry && onRetry ? (
            <button
              type="button"
              className="tr-btn tr-btn-primary tr-outcome-retry"
              onClick={onRetry}
              disabled={retryDisabled}
              data-testid="trends-scan-outcome-retry"
            >
              <RotateCcw size={14} aria-hidden="true" />
              Try again
            </button>
          ) : null}
          {hasDetails ? (
            <button
              type="button"
              className="tr-btn tr-btn-ghost tr-outcome-details"
              onClick={() => setDetailsOpen((open) => !open)}
              aria-expanded={detailsOpen}
              aria-controls={detailsId}
              data-testid="trends-scan-outcome-details"
            >
              Details
              {detailsOpen ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
            </button>
          ) : null}
          <button
            type="button"
            className="tr-btn tr-btn-ghost tr-outcome-dismiss"
            onClick={onDismiss}
            aria-label="Dismiss scan outcome"
            data-testid="trends-scan-outcome-dismiss"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      {detailsOpen && hasDetails ? (
        <div className="tr-outcome-raw" id={detailsId} data-testid="trends-scan-outcome-raw">
          <code>{outcome.raw}</code>
          <button
            type="button"
            className="tr-btn tr-btn-sm tr-outcome-copy"
            onClick={copyRaw}
            data-testid="trends-scan-outcome-copy"
          >
            <Copy size={13} aria-hidden="true" />
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      ) : null}
    </section>
  );
}
