"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, FileText, Loader2, RefreshCw, X } from "lucide-react";

import {
  REPORT_STATUS,
  isActiveReport,
  isMonthInProgress,
  lastFullMonth,
  reportMonthLabel,
  reportMonthOptions,
  socialReportDownloadName,
} from "@/lib/socialReports";

/**
 * Monthly Social Report: pick a month, build the PDF, download it.
 *
 * Shared by the Dashboard header and the Social KPI tab so both behave identically. The
 * worker builds the PDF from stored data; this dialog only queues it, shows its real
 * status and opens the download. Every state ends in data, an explicit empty message, or
 * an error with a retry: there is no silent blank.
 */
const POLL_MS = 4000;
const ENDPOINT = "/api/competitors/kpi/reports";

export function SocialReportDialog({ onClose }) {
  const [month, setMonth] = useState(() => lastFullMonth());
  const [reports, setReports] = useState(null); // null = loading
  const [unavailable, setUnavailable] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [starting, setStarting] = useState(false);
  const [downloadingId, setDownloadingId] = useState(null);
  const closeRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(ENDPOINT, { cache: "no-store" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Could not load reports");
      setReports(body.reports || []);
      setUnavailable(Boolean(body.unavailable));
      setLoadError(null);
    } catch (error) {
      setLoadError(error.message || "Could not load reports");
      setReports((current) => current ?? []);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event) => { if (event.key === "Escape") onClose?.(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const anyActive = (reports || []).some(isActiveReport);
  useEffect(() => {
    if (!anyActive) return undefined;
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [anyActive, load]);

  const forMonth = (reports || []).filter((row) => row.month === month);
  const latest = forMonth[0] || null;
  const active = forMonth.find(isActiveReport) || null;

  const generate = async () => {
    setStarting(true);
    setActionError(null);
    try {
      const res = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ month }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Could not start the report");
      await load();
    } catch (error) {
      setActionError(error.message || "Could not start the report");
      await load();
    } finally {
      setStarting(false);
    }
  };

  const download = async (row) => {
    setDownloadingId(row.id);
    setActionError(null);
    try {
      // Fetch the file from our own API first, so a failure shows a message instead of nothing,
      // then save it from memory. The storage link is another domain and is served inline.
      const res = await fetch(`${ENDPOINT}/${row.id}/file`, { cache: "no-store" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Could not download the PDF");
      }
      const blob = await res.blob();
      const href = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = href;
      link.download = socialReportDownloadName(row.month);
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(href), 10_000);
    } catch (error) {
      setActionError(error.message || "Could not download the PDF");
    } finally {
      setDownloadingId(null);
    }
  };

  const statusLine = starting
    ? "Starting the report"
    : active
      ? `${active.statusLabel}: ${reportMonthLabel(active.month)}`
      : latest?.status === REPORT_STATUS.COMPLETED
        ? `Ready: ${reportMonthLabel(latest.month)}`
        : latest?.status === REPORT_STATUS.FAILED
          ? `Failed: ${reportMonthLabel(latest.month)}`
          : "";

  // A portal to <body>: inside the page it sat under the stacked sidebar on small screens.
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Monthly social report"
      data-testid="social-report-dialog"
      className="srd-overlay"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}
    >
      <div className="glass-panel srd-panel">
        <div className="srd-head">
          <h3 className="srd-title"><FileText size={15} aria-hidden="true" /> Monthly Social Report</h3>
          <button ref={closeRef} type="button" aria-label="Close" onClick={onClose} className="srd-close">
            <X size={14} aria-hidden="true" />
          </button>
        </div>
        <p className="srd-sub">
          A PDF for our own Facebook, Instagram, YouTube and TikTok accounts: audience growth, top 10 posts per platform,
          what worked and what to do next. Built from stored data only; anything missing is shown as Not available.
        </p>

        <div className="srd-row">
          <label className="srd-field">
            Month
            <select value={month} onChange={(event) => { setMonth(event.target.value); setActionError(null); }} data-testid="social-report-month">
              {reportMonthOptions().map((key) => (
                <option key={key} value={key}>
                  {reportMonthLabel(key)}{isMonthInProgress(key) ? " (month in progress)" : ""}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={generate}
            disabled={starting || Boolean(active) || unavailable}
            data-testid="social-report-generate"
            className="tr-btn tr-btn-primary"
          >
            {starting || active
              ? <Loader2 size={13} className="srd-spin" aria-hidden="true" />
              : <FileText size={13} aria-hidden="true" />}
            {active ? "Building…" : latest ? "Generate again" : "Generate report"}
          </button>
        </div>

        {isMonthInProgress(month) && (
          <p className="srd-note" data-testid="social-report-progress-note">
            This month is not finished, so the report covers the days so far.
          </p>
        )}

        <p className="srd-status" role="status" aria-live="polite" data-testid="social-report-status">{statusLine}</p>

        {unavailable && (
          <p className="srd-error" data-testid="social-report-unavailable">
            Reports are not set up yet. The database migration for reports (067) still needs to be applied.
          </p>
        )}
        {loadError && (
          <p className="srd-error" data-testid="social-report-load-error">
            {loadError}{" "}
            <button type="button" className="srd-link" onClick={load}>Retry</button>
          </p>
        )}
        {actionError && <p className="srd-error" data-testid="social-report-action-error">{actionError}</p>}

        <div className="srd-list" data-testid="social-report-list">
          <div className="srd-list-head">
            <span>Recent reports</span>
            <button type="button" className="srd-link" onClick={load} aria-label="Refresh the list">
              <RefreshCw size={11} aria-hidden="true" /> Refresh
            </button>
          </div>
          {reports === null && <p className="srd-empty" data-testid="social-report-loading">Loading reports…</p>}
          {reports !== null && reports.length === 0 && !unavailable && (
            <p className="srd-empty" data-testid="social-report-empty">No report has been built yet. Choose a month and generate one.</p>
          )}
          {(reports || []).slice(0, 8).map((row) => (
            <div key={row.id} className="srd-item" data-testid="social-report-item" data-status={row.status}>
              <div className="srd-item-main">
                <strong>{row.monthLabel}</strong>
                <span className={`srd-badge srd-badge-${row.status}`}>{row.statusLabel}</span>
                {row.status === REPORT_STATUS.COMPLETED && row.narrativeStatus === "unavailable" && (
                  <span className="srd-hint">numbers only, no written commentary</span>
                )}
                {row.status === REPORT_STATUS.FAILED && <span className="srd-hint srd-hint-bad">{row.error}</span>}
              </div>
              {row.hasPdf && (
                <button
                  type="button"
                  className="tr-btn tr-btn-sm"
                  onClick={() => download(row)}
                  disabled={downloadingId === row.id}
                  data-testid="social-report-download"
                  aria-label={`Download the ${row.monthLabel} report`}
                >
                  {downloadingId === row.id ? <Loader2 size={11} className="srd-spin" aria-hidden="true" /> : <Download size={11} aria-hidden="true" />}
                  Download PDF
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** The trigger button plus its dialog. `variant` only changes how the button looks. */
export default function SocialReportButton({ variant = "dashboard" }) {
  const [open, setOpen] = useState(false);
  const className = variant === "kpi" ? "skpi-btn" : "tr-btn tr-btn-ghost srd-trigger";
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)} data-testid="social-report-open">
        <FileText size={variant === "kpi" ? 12 : 15} aria-hidden="true" /> Generate Report
      </button>
      {open && <SocialReportDialog onClose={() => setOpen(false)} />}
    </>
  );
}
