export function rankCtas(ads = []) {
  const counts = new Map();
  for (const ad of ads) {
    const display = String(ad?.ctaText || "").trim().replace(/\s+/g, " ").toUpperCase();
    if (!display) continue;
    counts.set(display, (counts.get(display) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label));
}
