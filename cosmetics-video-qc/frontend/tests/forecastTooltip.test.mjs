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

test("structured fields with both values and previous month", () => {
  const prev = { month: "2026-10", label: "Oct", target: null, actual: 5000 };
  const cur = { month: "2026-11", label: "Nov", target: 6000, actual: 6200 };
  const tooltip = forecastTooltip(cur, "actual", prev);
  assert.equal(tooltip.hasForecast, true);
  assert.equal(tooltip.achievedPct, 103);
  assert.equal(tooltip.diff, 200);
  assert.equal(tooltip.prevDiff, 1200);
  assert.equal(tooltip.prevPct, 24);
  assert.equal(tooltip.rows[0].display, "6.2K (6,200)");
  assert.equal(tooltip.rows[1].display, "6K (6,000)");
});

test("actual only omits forecast maths and shows -- for Forecast row", () => {
  const tooltip = forecastTooltip({ month: "2026-12", label: "Dec", target: null, actual: 21300 }, "actual");
  assert.equal(tooltip.hasForecast, false);
  assert.equal(tooltip.achievedPct, null);
  assert.equal(tooltip.diff, null);
  assert.equal(tooltip.prevDiff, null);
  assert.equal(tooltip.prevPct, null);
  assert.equal(tooltip.rows[0].display, "21.3K (21,300)");
  assert.equal(tooltip.rows[1].display, "--");
});

test("target only works via target or month series and shows -- for Actual row", () => {
  const targetOnly = { month: "2026-12", label: "Dec", target: 15000, actual: null };
  const byTarget = forecastTooltip(targetOnly, "target");
  const byMonth = forecastTooltip(targetOnly, "month");
  assert.equal(byTarget.hasForecast, true);
  assert.equal(byTarget.achievedPct, null);
  assert.equal(byTarget.diff, null);
  assert.equal(byTarget.rows[0].display, "--");
  assert.equal(byTarget.rows[1].display, "15K (15,000)");
  assert.equal(byMonth.series, "Forecast");
  assert.equal(byMonth.rows[0].display, "--");
});

test("zero previous actual avoids divide by zero", () => {
  const prev = { month: "2026-10", actual: 0 };
  const cur = { month: "2026-11", actual: 450, target: null };
  const tooltip = forecastTooltip(cur, "actual", prev);
  assert.equal(tooltip.prevDiff, 450);
  assert.equal(tooltip.prevPct, null);
  assert.equal(tooltip.rows[0].display, "450");
});

test("negative change vs previous month and vs forecast", () => {
  const prev = { month: "2026-10", actual: 2000 };
  const cur = { month: "2026-11", actual: 1800, target: 2200 };
  const tooltip = forecastTooltip(cur, "actual", prev);
  assert.equal(tooltip.diff, -400);
  assert.equal(tooltip.achievedPct, 82);
  assert.equal(tooltip.prevDiff, -200);
  assert.equal(tooltip.prevPct, -10);
});
