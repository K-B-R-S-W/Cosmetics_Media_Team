/**
 * RUN 11 / F-12: async status and error text is announced, not just painted.
 *
 * The run-10 a11y sweep found ZERO aria-live regions on the dashboard, analyzer,
 * competitors and settings pages, so a screen-reader user never learned that a load
 * failed or that a save succeeded. Login-flow pages already had it.
 *
 * This is a static guard over the page sources: each page must carry at least one
 * role=alert/role=status live region for its async outcome.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (relative) => fs.readFileSync(new URL(`../${relative}`, import.meta.url), "utf8");

const PAGES = [
  { name: "dashboard", file: "src/app/page.jsx" },
  { name: "analyzer", file: "src/app/analyzer/page.jsx" },
  { name: "competitors", file: "src/app/competitors/page.jsx" },
  { name: "settings", file: "src/app/settings/page.jsx" },
];

for (const page of PAGES) {
  test(`${page.name} has a live region for its async outcome`, () => {
    const source = read(page.file);
    const hasAlert = /role="alert"/.test(source);
    const hasStatus = /role="status"/.test(source);
    assert.ok(
      hasAlert || hasStatus,
      `${page.name} must announce an async outcome with role="alert" or role="status"`,
    );
  });
}

test("a failure is role=alert and a success is role=status on the analyzer", () => {
  const source = read("src/app/analyzer/page.jsx");
  // The two banners are separate: an error interrupts, a notice waits its turn.
  assert.match(source, /role="alert"/);
  assert.match(source, /role="status"[\s\S]{0,80}aria-live="polite"/);
});

test("the settings save outcome is announced in both directions", () => {
  const source = read("src/app/settings/page.jsx");
  assert.match(source, /role="status"[\s\S]{0,80}aria-live="polite"/);
  assert.match(source, /settings-save-error" role="alert"/);
  // And the load failure banner from F-01.
  assert.match(source, /settings-load-error[\s\S]{0,120}role="alert"|role="alert"[\s\S]{0,120}settings-load-error/);
});

test("the competitors feed and ads errors are alerts", () => {
  const source = read("src/app/competitors/page.jsx");
  assert.match(source, /organic-error" role="alert"/);
  assert.match(source, /ads-error" role="alert"/);
});
