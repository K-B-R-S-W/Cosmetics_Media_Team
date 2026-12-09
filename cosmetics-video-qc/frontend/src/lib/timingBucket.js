import forecastLimits from "../../../shared/forecast_limits.json" with { type: "json" };

export const MIN_TIMING_SAMPLE = Number(forecastLimits.min_timing_sample);
export const SRI_LANKA_OFFSET_MINUTES = 330;

const WEEKDAYS_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAY_INDEX = new Map(
  WEEKDAYS_FULL.flatMap((full, idx) => [
    [full.toLowerCase(), idx],
    [WEEKDAYS_SHORT[idx].toLowerCase(), idx],
  ]),
);

function pad2(n) {
  return String(n).padStart(2, "0");
}

function formatMinutesOfDay(totalMinutes) {
  const wrapped = ((totalMinutes % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${pad2(h)}:${pad2(m)}`;
}

/**
 * Convert a UTC day/hour bucket string like "Wednesday 20:00-21:00" to Sri Lanka time (UTC+5:30).
 * Handles half-hour shift and midnight day rollover (e.g. Wed 20:00 -> Thu 01:30).
 */
export function formatUtcBucketToSriLanka(bucketStr) {
  if (!bucketStr || typeof bucketStr !== "string") return null;
  const match = bucketStr.trim().match(/^([A-Za-z]+)\s+(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const dayIdx = WEEKDAY_INDEX.get(match[1].toLowerCase());
  if (dayIdx === undefined) return null;

  const startHour = Number(match[2]);
  const startMin = Number(match[3]);
  const endHour = Number(match[4]);
  const endMin = Number(match[5]);
  if (startHour > 23 || startMin > 59 || endHour > 24 || endMin > 59) return null;

  const startUtcMin = startHour * 60 + startMin;
  let endUtcMin = endHour * 60 + endMin;
  if (endUtcMin <= startUtcMin) endUtcMin += 1440;
  const durationMin = endUtcMin - startUtcMin;

  const startLkTotal = startUtcMin + SRI_LANKA_OFFSET_MINUTES;
  const dayShift = Math.floor(startLkTotal / 1440);
  const lkDayIdx = (dayIdx + dayShift + 7) % 7;
  const lkStartStr = formatMinutesOfDay(startLkTotal);
  const lkEndStr = formatMinutesOfDay(startLkTotal + durationMin);

  return `${WEEKDAYS_SHORT[lkDayIdx]} ${lkStartStr}–${lkEndStr} (Sri Lanka time)`;
}

const UTC_BUCKET_INLINE_RE = /\b(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+(\d{1,2}:\d{2}\s*[-–]\s*\d{1,2}:\d{2})(?!\s*\(Sri Lanka time\))/gi;

/**
 * Replace any inline UTC day/hour bucket labels in a stored sentence with Sri Lanka time.
 * Safe against double conversion: skips labels already followed by "(Sri Lanka time)".
 */
export function replaceUtcBucketsWithSriLanka(text) {
  if (!text || typeof text !== "string") return text;
  return text.replace(UTC_BUCKET_INLINE_RE, (fullMatch) => {
    const converted = formatUtcBucketToSriLanka(fullMatch);
    return converted || fullMatch;
  });
}

/**
 * Percentile-based timing score (0.90 to 1.10), matching backend/prediction/timing.py.
 * Each entry in `buckets` is { weekday, hour, bucket, rates: number[] }.
 */
export function scoreTimingBuckets(buckets = [], minSample = MIN_TIMING_SAMPLE) {
  const qualifying = [];
  for (const item of buckets || []) {
    const rates = Array.isArray(item?.rates)
      ? item.rates.map(Number).filter((v) => Number.isFinite(v))
      : [];
    if (rates.length < minSample) continue;
    const avg = rates.reduce((a, b) => a + b, 0) / rates.length;
    qualifying.push({
      weekday: item.weekday,
      hour: item.hour,
      bucket: item.bucket || `${item.weekday} ${pad2(item.hour)}:00-${pad2((Number(item.hour) + 1) % 24)}:00`,
      sample_size: rates.length,
      avg_rate: avg,
    });
  }

  const count = qualifying.length;
  const scored = qualifying.map((entry) => {
    let percentile = 50.0;
    if (count > 1) {
      const belowCount = qualifying.filter((other) => other.avg_rate < entry.avg_rate).length;
      percentile = Math.round((belowCount / (count - 1)) * 1000) / 10;
    }
    const timingScore = Math.round((0.9 + (percentile / 100.0) * 0.2) * 10000) / 10000;
    return {
      weekday: entry.weekday,
      hour: entry.hour,
      bucket: entry.bucket,
      bucket_sri_lanka: formatUtcBucketToSriLanka(entry.bucket),
      avg_engagement_rate: Math.round(entry.avg_rate * 10000) / 10000,
      sample_size: entry.sample_size,
      percentile_vs_other_buckets: percentile,
      timing_score: timingScore,
      is_industry_baseline: false,
    };
  });

  scored.sort((a, b) => b.avg_engagement_rate - a.avg_engagement_rate);
  return scored;
}
