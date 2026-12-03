import { redactLinks, scanResultSummary } from "./competitorPosts.js";
import { formatElapsed } from "./competitorProgress.js";

export const REUSED_OUTCOME_CLASSES = [
  "tr-outcome-card",
  "tr-outcome-main",
  "tr-outcome-icon",
  "tr-outcome-copy",
  "tr-outcome-title",
  "tr-outcome-sentence",
  "tr-outcome-chips",
  "tr-outcome-chip",
  "tr-outcome-actions",
  "tr-outcome-dismiss",
  "tr-btn",
  "tr-btn-ghost",
  "tr-btn-primary",
  "tr-btn-sm",
];

const PLATFORM_ORDER = ["instagram", "tiktok", "youtube", "facebook"];
const PLATFORM_LABELS = {
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube: "YouTube",
  facebook: "Facebook",
};

const STATUS_RANK = {
  failed: 0,
  skipped: 1,
  ok: 2,
  hidden: 3,
  no_change: 4,
};

export function redactSensitiveText(value) {
  if (value === null || value === undefined) return "";
  let text;
  try {
    text = typeof value === "string" ? value : String(value);
  } catch {
    return "";
  }
  return redactLinks(text)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(
      /\b([A-Za-z0-9_]*(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD)[A-Za-z0-9_]*)\s*[:=]\s*[^\s,;]+/gi,
      "$1=[redacted]",
    )
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-[redacted]")
    .trim();
}

export function isProfileScanRun(scan, results = []) {
  return scan?.runType === "competitor_profiles"
    || (Array.isArray(results) && results.some((row) => row?.kind === "profile"));
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function durationSecondsFor(scan) {
  const started = Date.parse(String(scan?.startedAt || scan?.started_at || ""));
  const finished = Date.parse(String(scan?.finishedAt || scan?.finished_at || ""));
  if (!Number.isFinite(started) || !Number.isFinite(finished)) return null;
  const seconds = Math.max(0, Math.round((finished - started) / 1000));
  return seconds > 0 && seconds < 86_400 ? seconds : null;
}

function formatPlatformLabel(platform) {
  const key = String(platform || "").trim().toLowerCase();
  if (!key) return "Unknown";
  return PLATFORM_LABELS[key] || key.charAt(0).toUpperCase() + key.slice(1);
}

function shortReason(text, maxLen = 72) {
  const clean = redactSensitiveText(text);
  if (!clean) return "";
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function normalizeRow(row, isProfiles, index) {
  const rawBrand = String(row?.competitor || row?.account || "Unknown target").trim().replace(/\s+/g, " ");
  const brand = rawBrand || "Unknown target";
  const brandKey = brand.toLowerCase();
  const platformKey = String(row?.platform || "unknown").trim().toLowerCase() || "unknown";
  const platformLabel = formatPlatformLabel(platformKey);

  if (isProfiles) {
    const followers = finiteNumber(row?.followers);
    const hasError = row?.status === "error" || Boolean(row?.error);
    const isSkipped = !hasError && (row?.status === "skipped" || Boolean(row?.skipped));
    const isHidden = !hasError && !isSkipped && row?.status === "empty";
    const isOk = !hasError && !isSkipped && !isHidden && row?.status === "ok" && followers !== null;

    if (hasError) {
      const rawError = redactSensitiveText(row?.error || row?.reason || "Unknown error");
      return {
        id: `${brandKey}-${platformKey}-${index}`,
        brand,
        brandKey,
        platform: platformKey,
        platformLabel,
        status: "failed",
        category: "problems",
        valueText: "Failed",
        reasonText: shortReason(rawError || "Failed"),
        rawError,
      };
    }
    if (isSkipped) {
      const reason = redactSensitiveText(row?.reason || "Skipped");
      return {
        id: `${brandKey}-${platformKey}-${index}`,
        brand,
        brandKey,
        platform: platformKey,
        platformLabel,
        status: "skipped",
        category: "problems",
        valueText: "Skipped",
        reasonText: shortReason(reason),
        rawError: reason.length > 72 ? reason : "",
      };
    }
    if (isHidden) {
      const reason = redactSensitiveText(row?.reason || "");
      return {
        id: `${brandKey}-${platformKey}-${index}`,
        brand,
        brandKey,
        platform: platformKey,
        platformLabel,
        status: "hidden",
        category: "no_change",
        valueText: "Hidden",
        reasonText: reason ? shortReason(reason) : "No public count",
        rawError: reason.length > 72 ? reason : "",
      };
    }
    if (isOk) {
      return {
        id: `${brandKey}-${platformKey}-${index}`,
        brand,
        brandKey,
        platform: platformKey,
        platformLabel,
        status: "ok",
        category: "updated",
        valueText: `${followers.toLocaleString("en-GB")} followers`,
        reasonText: "Updated",
        rawError: "",
      };
    }
    return {
      id: `${brandKey}-${platformKey}-${index}`,
      brand,
      brandKey,
      platform: platformKey,
      platformLabel,
      status: "no_change",
      category: "no_change",
      valueText: "No change",
      reasonText: redactSensitiveText(row?.reason || "No follower update"),
      rawError: "",
    };
  }

  const postsAdded = Math.max(0, Math.floor(finiteNumber(row?.posts_added) ?? 0));
  const adsAdded = Math.max(0, Math.floor(finiteNumber(row?.ads_added) ?? 0));
  const hasError = Boolean(row?.error);
  const isSkipped = !hasError && Boolean(row?.skipped);

  if (hasError) {
    const rawError = redactSensitiveText(row.error);
    return {
      id: `${brandKey}-${platformKey}-${index}`,
      brand,
      brandKey,
      platform: platformKey,
      platformLabel,
      status: "failed",
      category: "problems",
      valueText: "Failed",
      reasonText: shortReason(rawError || "Failed"),
      rawError,
    };
  }
  if (isSkipped) {
    const reason = redactSensitiveText(row?.reason || "Already snapshotted today");
    return {
      id: `${brandKey}-${platformKey}-${index}`,
      brand,
      brandKey,
      platform: platformKey,
      platformLabel,
      status: "skipped",
      category: "problems",
      valueText: "Skipped",
      reasonText: shortReason(reason),
      rawError: reason.length > 72 ? reason : "",
    };
  }
  if (postsAdded > 0 || adsAdded > 0) {
    const parts = [`${postsAdded} new ${postsAdded === 1 ? "post" : "posts"}`];
    if (adsAdded > 0) parts.push(`${adsAdded} new ${adsAdded === 1 ? "ad" : "ads"}`);
    return {
      id: `${brandKey}-${platformKey}-${index}`,
      brand,
      brandKey,
      platform: platformKey,
      platformLabel,
      status: "ok",
      category: "updated",
      valueText: parts.join(", "),
      reasonText: "",
      rawError: "",
    };
  }
  return {
    id: `${brandKey}-${platformKey}-${index}`,
    brand,
    brandKey,
    platform: platformKey,
    platformLabel,
    status: "no_change",
    category: "no_change",
    valueText: "0 new posts",
    reasonText: "No new posts",
    rawError: "",
  };
}

function groupRowsByBrand(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.brandKey)) {
      groups.set(row.brandKey, {
        key: row.brandKey,
        brand: row.brand,
        rows: [],
        failedCount: 0,
        problemCount: 0,
      });
    }
    const group = groups.get(row.brandKey);
    if (row.brand.length > group.brand.length) group.brand = row.brand;
    group.rows.push(row);
    if (row.status === "failed") group.failedCount += 1;
    if (row.category === "problems") group.problemCount += 1;
  }

  for (const group of groups.values()) {
    group.rows.sort((a, b) => {
      const rankDiff = (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9);
      if (rankDiff !== 0) return rankDiff;
      const leftPlatform = PLATFORM_ORDER.indexOf(a.platform);
      const rightPlatform = PLATFORM_ORDER.indexOf(b.platform);
      const platformDiff = (leftPlatform === -1 ? PLATFORM_ORDER.length : leftPlatform)
        - (rightPlatform === -1 ? PLATFORM_ORDER.length : rightPlatform);
      if (platformDiff !== 0) return platformDiff;
      return a.platform.localeCompare(b.platform);
    });
  }

  return [...groups.values()].sort((a, b) => {
    const aHasProblem = a.problemCount > 0 ? 0 : 1;
    const bHasProblem = b.problemCount > 0 ? 0 : 1;
    if (aHasProblem !== bHasProblem) return aHasProblem - bHasProblem;
    if (a.failedCount !== b.failedCount) return b.failedCount - a.failedCount;
    return a.key.localeCompare(b.key);
  });
}

export function competitorScanOutcome(scan) {
  if (!scan || typeof scan !== "object" || !Array.isArray(scan.results) || scan.results.length === 0) {
    return null;
  }
  const results = scan.results;
  const isProfiles = isProfileScanRun(scan, results);
  const summary = scanResultSummary(scan);

  let cardTone = "succeeded";
  let icon = "check";
  if (summary.tone === "amber") {
    cardTone = "partial";
    icon = scan.stoppedReason === "apify_credit_exhausted" ? "alert" : "clock";
  } else if (summary.tone === "neutral") {
    cardTone = "cancelled";
    icon = "slash";
  }

  let title;
  if (scan.stoppedReason === "apify_credit_exhausted") {
    title = "Apify credit exhausted";
  } else if (scan.cancelled) {
    title = isProfiles ? "Follower refresh stopped" : "Scan stopped";
  } else if (summary.tone === "amber") {
    title = isProfiles ? "Followers refreshed with issues" : "Scan finished with issues";
  } else if (summary.tone === "neutral") {
    title = isProfiles ? "Followers refreshed" : "Scan finished";
  } else {
    title = isProfiles ? "Followers refreshed" : "Scan complete";
  }

  const chips = [];
  if (isProfiles) {
    const updated = results.filter((row) => row?.status === "ok" && finiteNumber(row?.followers) !== null).length;
    const failed = results.filter((row) => row?.status === "error" || row?.error).length;
    const hidden = results.filter((row) => row?.status === "empty").length;
    const skipped = results.filter((row) => row?.status === "skipped" || row?.skipped).length;
    chips.push(`${updated} updated`);
    if (failed > 0) chips.push(`${failed} failed`);
    if (hidden > 0) chips.push(`${hidden} hidden`);
    if (skipped > 0) chips.push(`${skipped} skipped`);
  } else {
    const totalPosts = results.reduce((sum, row) => sum + (Math.max(0, Math.floor(finiteNumber(row?.posts_added) ?? 0))), 0);
    const failed = results.filter((row) => Boolean(row?.error)).length;
    const skipped = results.filter((row) => !row?.error && Boolean(row?.skipped)).length;
    chips.push(`${totalPosts} new ${totalPosts === 1 ? "post" : "posts"}`);
    if (failed > 0) chips.push(`${failed} failed`);
    if (skipped > 0) chips.push(`${skipped} skipped`);
  }

  const cost = finiteNumber(scan.costUsd);
  const costText = cost !== null ? `Apify cost: $${cost.toFixed(4)}` : null;
  if (cost !== null) chips.push(`Apify $${cost.toFixed(4)}`);

  const duration = durationSecondsFor(scan);
  if (duration !== null) chips.push(`${formatElapsed(duration)} elapsed`);

  return {
    isProfiles,
    cardTone,
    legacyTone: summary.tone,
    icon,
    title,
    sentence: summary.text,
    chips: chips.slice(0, 4),
    costText,
  };
}

export function buildScanDetailsModel(scan, { filter = null } = {}) {
  const results = Array.isArray(scan?.results) ? scan.results : [];
  const isProfiles = isProfileScanRun(scan, results);
  const rows = results.map((row, index) => normalizeRow(row, isProfiles, index));

  const counts = {
    all: rows.length,
    problems: rows.filter((row) => row.category === "problems").length,
    updated: rows.filter((row) => row.category === "updated").length,
    no_change: rows.filter((row) => row.category === "no_change").length,
  };

  const validFilters = new Set(["all", "problems", "updated", "no_change"]);
  const activeFilter = filter && validFilters.has(filter)
    ? filter
    : (counts.problems > 0 ? "problems" : "all");

  let visibleRows;
  let collapsedRows = [];

  if (activeFilter === "all") {
    const signalRows = rows.filter((row) => row.category !== "no_change");
    const quietRows = rows.filter((row) => row.category === "no_change");
    if (signalRows.length > 0 && quietRows.length > 0) {
      visibleRows = signalRows;
      collapsedRows = quietRows;
    } else if (signalRows.length === 0 && quietRows.length > 0) {
      visibleRows = [];
      collapsedRows = quietRows;
    } else {
      visibleRows = signalRows;
    }
  } else {
    visibleRows = rows.filter((row) => row.category === activeFilter);
  }

  const groups = groupRowsByBrand(visibleRows);
  const collapsedGroups = groupRowsByBrand(collapsedRows);

  const rawScanError = scan?.error ? redactSensitiveText(scan.error) : "";
  const hasDuplicateError = rawScanError && rows.some((row) => row.rawError && row.rawError.includes(rawScanError));
  const scanError = rawScanError && !hasDuplicateError ? rawScanError : null;

  const cost = finiteNumber(scan?.costUsd);
  const costText = cost !== null ? `Apify cost: $${cost.toFixed(4)}` : null;

  const collapsedLabel = isProfiles
    ? `${collapsedRows.length} ${collapsedRows.length === 1 ? "profile" : "profiles"} with no change`
    : `${collapsedRows.length} ${collapsedRows.length === 1 ? "profile" : "profiles"} with no new posts`;

  return {
    isProfiles,
    activeFilter,
    counts,
    groups,
    collapsedGroups,
    collapsedCount: collapsedRows.length,
    collapsedLabel,
    scanError,
    costText,
  };
}

export function formatScanDetailsAsText(model, outcome = null) {
  const lines = [];
  if (outcome?.title) lines.push(outcome.title);
  if (outcome?.sentence) lines.push(redactSensitiveText(outcome.sentence));
  if (lines.length) lines.push("");

  const renderGroups = (groups) => {
    for (const group of groups) {
      lines.push(group.brand);
      for (const row of group.rows) {
        const detail = row.rawError || row.reasonText;
        const suffix = detail && detail !== row.valueText ? ` - ${redactSensitiveText(detail)}` : "";
        lines.push(`  - ${row.platformLabel}: ${row.valueText}${suffix}`);
      }
    }
  };

  renderGroups(model?.groups || []);
  if (model?.collapsedGroups?.length) {
    if (model.groups?.length) lines.push("");
    lines.push(model.collapsedLabel);
    renderGroups(model.collapsedGroups);
  }
  if (model?.scanError) {
    lines.push("");
    lines.push(`Error: ${redactSensitiveText(model.scanError)}`);
  }
  if (model?.costText) {
    lines.push("");
    lines.push(model.costText);
  }
  return lines.join("\n").trim();
}
