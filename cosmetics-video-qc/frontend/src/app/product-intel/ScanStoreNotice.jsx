"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";

import {
  cooldownOfStore,
  formatClock,
  formatCountdown,
  resumeLabel,
} from "@/lib/productIntel/rateLimit.js";
import {
  brightDataReason,
  usedFallback,
} from "@/lib/productIntel/brightdata.js";
import { brightDataSummary } from "./scanPopupHelpers";

/**
 * The compact error row under one store in the Scan popup.
 *
 * A 429 is an amber "Rate limited · retry at 3:41 PM" chip with a live
 * countdown. 403/CAPTCHA keep the red "Blocked" chip. The technical string
 * ("blocked with HTTP 429 after 2 retries (waited 40s)") is behind a 12px
 * "Details" toggle in mono, so the row never grows tall on its own.
 *
 * A blocked feed scan also says where the next attempt will resume, because a
 * resume is the whole difference between "this store is stuck" and "this store
 * is 3 pages in": the line is rendered only when a live cursor exists.
 *
 * A scan that read pages through the Bright Data fallback says so, with the
 * pages, the credits it spent and the budget left. The label only appears when
 * pages were actually retrieved: a budget refusal reserves nothing.
 */
export default function ScanStoreNotice({
  latest = null,
  rateLimit = null,
  rateLimitedUntil = null,
  store = null,
  now = Date.now(),
}) {
  const [open, setOpen] = useState(false);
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
  // Only a blocked/partial row resumes; a Complete store has no cursor at all.
  const resume = resumeLabel(
    { ...(store || {}), status: latest?.status || store?.status },
    now,
  );
  const brightdata = store?.brightdata || null;
  const viaFallback = usedFallback(brightdata);
  if (!rateLimited && !blocked && !count && !resume && !viaFallback) return null;

  const fallbackReason = brightDataReason(brightdata);
  // The scan's own error message already names a provider failure; the plain
  // reason is only the fallback for a row that has no message at all.
  const technical =
    errors[0]?.message
    || errors[0]?.error
    || latest?.note
    || fallbackReason
    || (rateLimited ? "blocked with HTTP 429" : errorClass || "Blocked");

  return (
    <div
      className="pi-small"
      data-testid="scan-store-notice"
      style={{
        marginTop: 2,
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
          data-testid="scan-store-notice-detail"
          style={{
            flexBasis: "100%",
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
            fontSize: 12,
            color: "var(--text-muted)",
            whiteSpace: "normal",
            overflowWrap: "anywhere",
          }}
        >
          {technical}
        </div>
      ) : null}
    </div>
  );
}
