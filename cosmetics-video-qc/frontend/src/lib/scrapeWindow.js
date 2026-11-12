export const SCRAPE_WINDOW_DAYS = [7, 14, 30];
export const DEFAULT_SCRAPE_WINDOW_DAYS = 7;

export function normalizeScrapeDays(value) {
  if (value === null || value === undefined || value === "") return null;
  const days = Number(value);
  return SCRAPE_WINDOW_DAYS.includes(days) ? days : null;
}
