/**
 * RUN 11 / F-01 follow-up: modelRouting must survive the settings merge.
 *
 * mergeSettings() only walks DEFAULT_SETTINGS (the editable sections), so a naive
 * merge dropped the route's modelRouting field and the Cost tab silently showed
 * "Not set (backend default)". This is the regression that the settings-p19 e2e spec
 * caught, pinned here as a unit test.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

const { mergeSettings, mergeSettingsWithRouting } = await import(
  "../src/app/settings/page.jsx"
);

test("mergeSettings keeps every section complete for a partial body", () => {
  const { data, shapeProblems } = mergeSettings({ brand: {} });
  assert.equal(typeof data.brand.prohibitedClaims, "string");
  assert.ok(data.brand.prohibitedClaims.length > 0);
  assert.equal(typeof data.platforms.hookWindowSec, "number");
  assert.equal(typeof data.cost.dailySpendCap, "number");
  assert.deepEqual(shapeProblems, []);
});

test("mergeSettings handles null, arrays and scalars without throwing", () => {
  for (const value of [null, [], "oops", 42]) {
    const { data } = mergeSettings(value);
    assert.equal(typeof data.brand.prohibitedClaims, "string");
  }
});

test("modelRouting is carried through the merge", () => {
  const merged = mergeSettingsWithRouting({
    brand: {},
    modelRouting: {
      visionModel: "gemini-3.1-pro-preview",
      transcribeModel: "gemini-2.5-flash",
      fallbackPolicy: "single key",
    },
  });
  assert.equal(merged.data.modelRouting.visionModel, "gemini-3.1-pro-preview");
  assert.equal(merged.data.modelRouting.transcribeModel, "gemini-2.5-flash");
  // The editable defaults are still complete.
  assert.ok(merged.data.brand.prohibitedClaims.length > 0);
});

test("a missing or wrong-shaped modelRouting is simply absent", () => {
  assert.equal(mergeSettingsWithRouting({}).data.modelRouting, undefined);
  assert.equal(mergeSettingsWithRouting({ modelRouting: "oops" }).data.modelRouting, undefined);
  assert.equal(mergeSettingsWithRouting({ modelRouting: [] }).data.modelRouting, undefined);
});
