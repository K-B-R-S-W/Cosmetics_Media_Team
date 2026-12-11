/**
 * CHECKPOINT 16 verification config.
 *
 * The shared `playwright.config.mjs` records `trace: "on-first-retry"`,
 * `screenshot: "only-on-failure"` and `video: "off"`. CLAUDE.md rule 1 requires
 * trace, screenshot AND video ON for every test on every UI change, so this config
 * inherits the real one and only overrides those three — the web server, the fake
 * identity provider, the storage state and the projects are unchanged.
 *
 *   npx playwright test --config playwright.claude.config.mjs
 */
import base from "./playwright.config.mjs";

export default {
  ...base,
  // UI mode selects only the FIRST project. With "setup" first it listed nothing
  // but the two sign-ins. "chromium" still depends on "setup", so that runs first.
  projects: [...base.projects].sort((project) => (project.name === "setup" ? 1 : -1)),
  use: {
    ...base.use,
    trace: "on",
    screenshot: "on",
    video: "on",
  },
  // Evidence for every test, not only failures, into a dedicated folder so it does not
  // collide with the normal run.
  outputDir: "test-results/claude",
};
