// P4.3: per-video and per-day cost view for the Settings Costs tab. Everything
// comes from the existing usage_events ledger — no second ledger, no new chart lib.

export const DEFAULT_DAILY_BUDGET_USD = 5;

export function dailyBudgetUsd(env = process.env) {
  const raw = Number(env?.DAILY_BUDGET_USD);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_DAILY_BUDGET_USD;
}

function dayKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

export function roundUsd(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round(number * 1e6) / 1e6;
}

export function summarizeCosts({ usageRows, jobRows, videoRows, dailyBudgetUsd: budget, now } = {}) {
  const usage = Array.isArray(usageRows) ? usageRows : [];
  const jobs = Array.isArray(jobRows) ? jobRows : [];
  const videos = Array.isArray(videoRows) ? videoRows : [];
  const today = now instanceof Date ? now : new Date();
  const todayKey = dayKey(today);
  const monthKey = todayKey ? todayKey.slice(0, 7) : null;

  const jobById = new Map(jobs.filter(Boolean).map((job) => [job.id, job]));
  const videoById = new Map(videos.filter(Boolean).map((video) => [video.id, video]));

  let todayTotalUsd = 0;
  let monthTotalUsd = 0;
  const perJob = new Map();

  for (const row of usage) {
    const cost = Number(row?.estimated_cost_usd);
    const value = Number.isFinite(cost) ? cost : 0;
    const key = dayKey(row?.timestamp);
    if (key === todayKey) todayTotalUsd += value;
    if (key && monthKey && key.slice(0, 7) === monthKey) monthTotalUsd += value;

    const jobId = row?.job_id || "unattributed";
    const entry = perJob.get(jobId) || { jobId, costUsd: 0, calls: 0, models: new Set() };
    entry.costUsd += value;
    entry.calls += 1;
    if (row?.model) entry.models.add(String(row.model));
    perJob.set(jobId, entry);
  }

  const perVideo = [...perJob.values()]
    .map((entry) => {
      const job = jobById.get(entry.jobId);
      const videoId = job?.video_id || null;
      const video = videoId ? videoById.get(videoId) : null;
      return {
        jobId: entry.jobId,
        videoId,
        filename: video?.filename || (entry.jobId === "unattributed" ? "unattributed" : "unknown"),
        costUsd: roundUsd(entry.costUsd),
        calls: entry.calls,
        models: [...entry.models].sort(),
      };
    })
    .sort((a, b) => b.costUsd - a.costUsd);

  const budgetValue = Number.isFinite(Number(budget)) && Number(budget) > 0
    ? Number(budget)
    : DEFAULT_DAILY_BUDGET_USD;

  return {
    todayTotalUsd: roundUsd(todayTotalUsd),
    monthTotalUsd: roundUsd(monthTotalUsd),
    dailyBudgetUsd: roundUsd(budgetValue),
    remainingUsd: roundUsd(Math.max(0, budgetValue - todayTotalUsd)),
    // P2.1 blocks a new analysis once today's spend reaches the budget.
    budgetReached: todayTotalUsd >= budgetValue,
    perVideo,
    today: todayKey,
    month: monthKey,
  };
}
