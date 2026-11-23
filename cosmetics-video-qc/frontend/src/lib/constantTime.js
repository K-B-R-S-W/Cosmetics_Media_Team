/**
 * RUN 11 / F-10: a constant-time string comparison that works in BOTH runtimes.
 *
 * `src/lib/adminAuth.js` already has a strong version, but it imports node:crypto and
 * is therefore server-only. `competitorSchedule.js` is imported by the Competitors page
 * and the Schedule dialog as well as by the cron route, so it cannot pull in node:crypto.
 *
 * This implementation never returns early and always performs the same number of
 * iterations (the longer input), so a prefix match cannot be told apart from a
 * mismatch by timing. It is deliberately tiny: no hashing, no allocation.
 */
export function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const lengthDiff = left.length ^ right.length;
  const longest = Math.max(left.length, right.length);
  let diff = lengthDiff;
  for (let index = 0; index < longest; index += 1) {
    // charCodeAt() is NaN past the end; `|| 0` turns that into a neutral 0.
    diff |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return diff === 0;
}
