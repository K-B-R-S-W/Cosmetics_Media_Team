"use client";

import { useState } from "react";
import { Check, ChevronDown, Copy } from "lucide-react";

import {
  cooldownOfStore,
  formatClock,
  formatCountdown,
  resumeLabel,
} from "@/lib/productIntel/rateLimit.js";
import {
  brightDataFacts,
  brightDataReason,
  usedFallback,
} from "@/lib/productIntel/brightdata.js";
import { STORE_STATUS } from "@/lib/productIntel/constants.js";
import { formatDateTime, formatDuration, formatNumber } from "@/lib/productIntel/format.js";
import { brightDataSummary, friendlyScanError, routeLabel } from "./scanPopupHelpers";

export default function ScanStoreNotice({
  latest = null,
  rateLimit = null,
  rateLimitedUntil = null,
  store = null,
  now = Date.now(),
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const errors = Array.isArray(latest?.errors) ? latest.errors : [];
  const errorClass = String(
    latest?.error_class || errors[0]?.class || (rateLimit ? "http_429" : ""),
  );
  const cooldown = cooldownOfStore({
    rate_limited_until:
      rateLimitedUntil
      || latest?.rate_limited_until
      || rateLimit?.retry_at
      || null,
    rate_limit: latest?.rate_limit || rateLimit || null,
  });
  const rateLimited = errorClass === "http_429" || Boolean(cooldown && cooldown.until > now);
  const blocked = ["http_403", "http_401", "captcha"].includes(errorClass);
  const count = errors.length;
  const resume = resumeLabel(
    { ...(store || {}), status: latest?.status || store?.status },
    now,
  );
  const brightdata = store?.brightdata || null;
  const viaFallback = usedFallback(brightdata);
  if (!rateLimited && !blocked && !count && !resume && !viaFallback) return null;

  const fallbackReason = brightDataReason(brightdata);
  const technical =
    errors[0]?.message
    || errors[0]?.error
    || latest?.note
    || fallbackReason
    || (rateLimited ? "blocked with HTTP 429" : errorClass || "Blocked");

  const statusKey = String(latest?.status || store?.status || "");
  const statusText = statusKey === "partial" && errorClass === "stopped"
    ? "Stopped"
    : STORE_STATUS[statusKey] || (viaFallback ? "Complete" : "Details");
  const statusTone =
    statusKey === "complete"
      ? "pi-tag-ok"
      : ["failed", "blocked"].includes(statusKey)
        ? "pi-tag-bad"
        : "pi-tag-warn";

  const friendlyText = friendlyScanError({
    errorClass,
    message: errors[0]?.message || errors[0]?.error || fallbackReason || "",
    note: latest?.note || "",
    status: statusKey,
    brightdata,
  });

  const when = latest?.finished_at || latest?.created_at || null;
  const facts = [];
  if (Number.isFinite(Number(latest?.pages_read)) && Number(latest?.pages_read) > 0) {
    facts.push(["Pages read", formatNumber(latest.pages_read)]);
  }
  if (Number.isFinite(Number(latest?.records_read)) && Number(latest?.records_read) >= 0) {
    facts.push(["Products read", formatNumber(latest.records_read)]);
  }
  if (Number.isFinite(Number(latest?.duration_sec)) && Number(latest?.duration_sec) > 0) {
    facts.push(["Duration", formatDuration(latest.duration_sec)]);
  }
  const route = routeLabel(store?.extraction_route);
  if (route) facts.push(["Route", route]);
  if (viaFallback) {
    facts.push(["Fallback", brightDataFacts(brightdata) || brightDataSummary(brightdata)]);
  }

  function copyTechnical(event) {
    event.stopPropagation();
    const text = [errorClass ? `class: ${errorClass}` : null, technical].filter(Boolean).join("\n");
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div
      className="pi-small"
      data-testid="scan-store-notice"
      style={{
        marginTop: 4,
        display: "flex",
        alignItems: "center",
        gap: 8,
        flexWrap: "wrap",
        fontSize: 12,
        lineHeight: "16px",
        color: "var(--text-muted)",
      }}
    >
      {rateLimited ? (
        <span
          className="pi-tag pi-tag-warn"
          data-testid="scan-rate-limited-chip"
          style={{ fontSize: 11, padding: "1px 7px" }}
        >
          Rate limited
          {cooldown
            ? ` · retry at ${formatClock(cooldown.retry_at, now)}${
                cooldown.until > now ? ` (${formatCountdown(cooldown.retry_at, now)})` : ""
              }`
            : ""}
        </span>
      ) : null}
      {!rateLimited && blocked ? (
        <span
          className="pi-tag pi-tag-bad"
          data-testid="scan-blocked-chip"
          style={{ fontSize: 11, padding: "1px 7px" }}
        >
          Blocked
        </span>
      ) : null}
      {viaFallback ? (
        <span
          className="pi-tag"
          data-testid="scan-brightdata-chip"
          style={{ fontSize: 11, padding: "1px 7px" }}
        >
          Via Bright Data
        </span>
      ) : null}
      {viaFallback ? (
        <span data-testid="scan-brightdata-facts">{brightDataSummary(brightdata)}</span>
      ) : null}
      {resume ? (
        <span data-testid="scan-resume-label">{resume}</span>
      ) : null}
      {!rateLimited && !blocked && count ? (
        <span>{count} error{count === 1 ? "" : "s"}</span>
      ) : null}
      <button
        type="button"
        className="pi-details-button"
        aria-expanded={open}
        aria-label={store?.domain ? `Details for ${store.domain}` : "Details"}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((value) => !value);
        }}
      >
        <span>Details</span>
        <ChevronDown
          size={12}
          style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform 150ms ease" }}
        />
      </button>
      {open ? (
        <div
          className="pi-details-panel"
          data-testid="scan-store-notice-detail"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="pi-details-header">
            <span className={`pi-tag ${statusTone}`} style={{ fontSize: 10, padding: "1px 7px" }}>
              {statusText}
            </span>
            {store?.domain ? (
              <span style={{ color: "#fff", fontWeight: 600, fontSize: 12 }}>{store.domain}</span>
            ) : null}
            {when ? (
              <span className="pi-small" style={{ marginLeft: "auto" }}>{formatDateTime(when)}</span>
            ) : null}
          </div>

          <p className="pi-details-summary">{friendlyText}</p>

          {facts.length > 0 ? (
            <dl className="pi-details-facts">
              {facts.map(([label, value]) => (
                <div key={label} className="pi-details-fact">
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          ) : null}

          <details className="pi-disclosure" style={{ marginTop: 8 }}>
            <summary className="pi-disclosure-summary" style={{ fontSize: 11 }}>
              <span>Technical details</span>
              <ChevronDown size={12} className="pi-disclosure-chevron" />
            </summary>
            <div className="pi-details-tech">
              <div style={{ flex: 1, minWidth: 0 }}>
                {errorClass ? <div style={{ opacity: 0.75 }}>class: {errorClass}</div> : null}
                <div>{technical}</div>
              </div>
              <button
                type="button"
                className="pi-details-button"
                onClick={copyTechnical}
                aria-label="Copy technical details"
                title="Copy technical details"
              >
                {copied ? <Check size={11} /> : <Copy size={11} />}
                <span>{copied ? "Copied" : "Copy"}</span>
              </button>
            </div>
          </details>
        </div>
      ) : null}
    </div>
  );
}
