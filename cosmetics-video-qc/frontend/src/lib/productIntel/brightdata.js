/**
 * Bright Data fallback facts the worker writes into the job details JSONB.
 *
 * `product_intel_store_scans` has no details column, so the per-store transport
 * summary lives on `product_intel_scan_jobs.details.brightdata`, next to
 * `progress` and `rate_limit`. This module is the one place that reads it, so
 * the store rows, the scan notice and the tests cannot disagree about the shape.
 */
import { formatNumber, plural } from "./format.js";
import { latestJobByStore } from "./rateLimit.js";

function objectOf(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** The normalised fallback summary on one job, or null when it made no request. */
export function brightDataOfJob(job) {
  const raw = objectOf(objectOf(job?.details).brightdata);
  if (!Object.keys(raw).length) return null;
  const byMethod = objectOf(raw.pages_by_method);
  const direct = Math.max(0, numberOrNull(byMethod.direct) || 0);
  const fallback = Math.max(0, numberOrNull(byMethod.brightdata_fallback) || 0);
  const credits = Math.max(0, numberOrNull(raw.credits_reserved) || 0);
  return {
    pages_by_method: { direct, brightdata_fallback: fallback },
    pages: Array.isArray(raw.pages) ? raw.pages : [],
    credits_reserved: credits,
    budget_remaining: numberOrNull(raw.budget_remaining),
    monthly_ceiling: numberOrNull(raw.monthly_ceiling),
    page_cap_reached: Boolean(raw.page_cap_reached),
    failure_reason: raw.failure_reason ? String(raw.failure_reason) : null,
    activated_by: raw.activated_by ? String(raw.activated_by) : null,
    requests: Math.max(0, numberOrNull(raw.requests) || 0),
  };
}

/** The newest job's fallback summary per store. */
export function brightDataByStore(jobs = []) {
  const out = {};
  for (const [storeId, job] of latestJobByStore(jobs)) {
    const info = brightDataOfJob(job);
    if (!info) continue;
    out[storeId] = {
      ...info,
      job_id: job.id || null,
      scan_id: job.scan_id || null,
      job_status: job.status || null,
    };
  }
  return out;
}

/**
 * Only a scan that actually READ pages through the provider gets the label.
 * A budget refusal reserves nothing and retrieves nothing, so it must never be
 * described as "retrieved via Bright Data fallback".
 */
export function usedFallback(info) {
  return Boolean(info && Number(info.pages_by_method?.brightdata_fallback) > 0);
}

/** Short facts for the scan row: pages, credits, budget left, cap. */
export function brightDataFacts(info) {
  if (!usedFallback(info)) return "";
  const direct = info.pages_by_method.direct;
  const fallback = info.pages_by_method.brightdata_fallback;
  const parts = [];
  if (direct > 0) {
    // Total first, then how it was split: "4 pages: 1 direct, 3 via Bright Data".
    parts.push(
      `${plural(direct + fallback, "page")}: ${formatNumber(direct)} direct, `
        + `${formatNumber(fallback)} via Bright Data`,
    );
  } else {
    parts.push(`${plural(fallback, "page")} via Bright Data`);
  }
  parts.push(plural(info.credits_reserved, "credit"));
  if (info.budget_remaining !== null && info.monthly_ceiling !== null) {
    parts.push(
      `${formatNumber(info.budget_remaining)} of ${formatNumber(
        info.monthly_ceiling,
      )} left`,
    );
  }
  if (info.page_cap_reached) parts.push("page cap reached");
  return parts.join(" · ");
}

/** A human reason for the technical line; never the raw provider payload. */
export function brightDataReason(info) {
  if (!info?.failure_reason) return null;
  const reasons = {
    brightdata_budget: "Bright Data monthly budget reached",
    brightdata_http: "Bright Data answered a non-200 status",
    brightdata_network: "Bright Data request failed",
    brightdata_records: "Bright Data returned an unusable record set",
    brightdata_record_error: "Bright Data record carried an error",
    brightdata_page_html: "Bright Data record had no page_html",
    brightdata_json: "Bright Data page_html was not valid JSON",
    brightdata_format: "Bright Data page_html had no products list",
    brightdata_page_cap: "Bright Data page cap reached",
    brightdata_stopped: "scan stopped between Bright Data pages",
  };
  return reasons[info.failure_reason] || info.failure_reason;
}
