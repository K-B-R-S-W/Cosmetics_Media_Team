import test from "node:test";
import assert from "node:assert/strict";

import { forecastTooltip } from "../src/lib/forecastTooltip.js";

const entry = {
  month: "2026-11",
  label: "Nov",
  target: 5000,
  actual: 6200,
  achieved: 1.24,
};

test("P20 an Actual bar names the month, series, exact value and gap", () => {
  const tooltip = forecastTooltip(entry, "actual");
  assert.equal(tooltip.monthLabel, "November 2026");
  assert.equal(tooltip.series, "Actual");
  assert.equal(tooltip.value, 6200);
  assert.equal(tooltip.difference, 1200);
  assert.equal(tooltip.text, "November 2026 · Actual · 6,200 · +1,200 vs forecast");
});

test("P20 a Forecast bar shows the series and a zero difference", () => {
  const tooltip = forecastTooltip(entry, "target");
  assert.equal(tooltip.series, "Forecast");
  assert.equal(tooltip.difference, 0);
  assert.match(tooltip.text, /Forecast · 5,000 · the forecast$/);
});

test("P20 an actual below the forecast shows a signed negative difference", () => {
  const tooltip = forecastTooltip({ ...entry, actual: 4200 }, "actual");
  assert.equal(tooltip.difference, -800);
  assert.match(tooltip.text, /· -800 vs forecast$/);
});

test("P20 a month without a target says no forecast, and a missing bar is null", () => {
  const tooltip = forecastTooltip({ ...entry, target: null }, "actual");
  assert.equal(tooltip.difference, null);
  assert.match(tooltip.text, /no forecast$/);
  assert.equal(forecastTooltip({ ...entry, actual: null }, "actual"), null);
});
