/**
 * CHECKPOINT 10 F.2 — global pre-flight for the Playwright run.
 *
 * Runs once, before any spec and before the web server. It both:
 *
 *  1. refuses to start when a fake Supabase provider is already answering on
 *     port 54321 — that is a leftover from a PREVIOUS run, whose one-shot
 *     invite and recovery tokens are already consumed. Six auth specs would then
 *     fail with confusing errors. The message names the PID and the exact kill
 *     command, so the run fails fast and clearly instead.
 *  2. binds a fresh provider for this run.
 *
 * Keeping the start here (and not in `playwright.config.mjs`) is what makes the
 * check meaningful: Playwright evaluates the config in a separate module
 * instance, so a start from there could not be told apart from a leftover.
 */
import {
  ensureFakeSupabaseStrict,
  resetFakeSupabaseState,
} from "./support/fakeSupabase.mjs";
import { assertNoStaleFakeSupabase } from "./support/preflightFakeSupabase.mjs";

export default async function globalSetup() {
  await assertNoStaleFakeSupabase({ allowExisting: false });
  await ensureFakeSupabaseStrict();
  resetFakeSupabaseState();
}
