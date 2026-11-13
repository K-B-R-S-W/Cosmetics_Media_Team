/**
 * V5 H4 — the profiles-only refresh estimate shared by the API and the confirm dialog.
 *
 * Unit prices are the confirmed Free-plan event costs from docs/competitor-intel-runbook.md:
 * YouTube $0.004 x 2 events, Facebook $0.012/page, Instagram $0.0026/profile,
 * TikTok $0.0037/result + $0.001 actor start.
 */

export const PROFILE_REFRESH_CAP_USD = 0.50;
export const PROFILE_REFRESH_CALL_EST_USD = 0.008;

export const PROFILE_UNIT_COSTS_USD = {
  youtube: 0.008,
  facebook: 0.012,
  instagram: 0.0026,
  tiktok: 0.0047,
};

export const PROFILE_PLATFORMS = ["instagram", "tiktok", "youtube", "facebook"];

export function estimateProfileRefresh(counts = {}) {
  const byPlatform = {};
  let accounts = 0;
  let totalUsd = 0;
  for (const platform of PROFILE_PLATFORMS) {
    const count = Math.max(0, Number(counts?.[platform]) || 0);
    const unitUsd = PROFILE_UNIT_COSTS_USD[platform];
    const subtotalUsd = count * unitUsd;
    byPlatform[platform] = { count, unitUsd, subtotalUsd };
    accounts += count;
    totalUsd += subtotalUsd;
  }
  return {
    accounts,
    totalUsd: Math.round(totalUsd * 10000) / 10000,
    byPlatform,
    capUsd: PROFILE_REFRESH_CAP_USD,
    callEstUsd: PROFILE_REFRESH_CALL_EST_USD,
  };
}

export function formatEstimateUsd(value) {
  const number = Number(value);
  return Number.isFinite(number) ? `$${number.toFixed(2)}` : "$0.00";
}
