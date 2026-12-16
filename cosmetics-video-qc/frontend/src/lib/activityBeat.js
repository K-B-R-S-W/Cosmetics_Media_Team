/**
 * When the browser should report "this person has the site open". Pure decisions plus
 * the storage keys; every open tab shares them through localStorage.
 */
export const LAST_INPUT_KEY = "activity:last-input";
export const LAST_BEAT_KEY = "activity:last-beat";
export const IDLE_LIMIT_MS = 2 * 60 * 60 * 1000;
export const BEAT_EVERY_MS = 55_000;
export const TICK_MS = 15_000;
export const INPUT_WRITE_EVERY_MS = 10_000;

export function shouldBeat({ now, lastInput, lastBeat }) {
  if (!Number.isFinite(lastInput) || now - lastInput >= IDLE_LIMIT_MS) return false;
  if (Number.isFinite(lastBeat) && lastBeat <= now && now - lastBeat < BEAT_EVERY_MS) return false;
  return true;
}
