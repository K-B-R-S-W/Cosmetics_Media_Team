/**
 * P4.1 hotfix guards — the report page and the past-reports list must render.
 *
 * Baseline and non-baseline reports, with a fixture shaped exactly like
 * `/api/competitors/reports/[reportId]`. Any thrown error fails, and so does a
 * console.error that mentions an undefined value.
 */
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import {
  setupDom,
  installFetchMock,
  assertNoUndefinedErrors,
  clearConsoleErrors,
} from "./support/dom.mjs";
import { reportFixture, REPORTS_LIST_RESPONSE } from "./support/fixtures.mjs";

setupDom();
const { render, screen, waitFor, cleanup } = await import("@testing-library/react");
const CompetitorReportPage = (await import("../src/app/competitors/report/[id]/page.jsx")).default;
const CompetitorReportsPage = (await import("../src/app/competitors/reports/page.jsx")).default;

beforeEach(() => {
  cleanup();
  clearConsoleErrors();
});
after(() => cleanup());

function mountReport(report) {
  installFetchMock([["/api/competitors/reports/", { json: report }]]);
  return render(createElement(CompetitorReportPage, { params: Promise.resolve({ id: report.id }) }));
}

test("a comparison report renders its facts, ranking and AI summary", async () => {
  mountReport(reportFixture());
  await waitFor(() => assert.ok(screen.getByText(/Competitor progress report/i)));
  assert.ok(screen.getByText(/Spa Ceylon grew its Instagram audience/i));
  assert.ok(screen.getByText(/Written by nvidia\/nemotron-3\.5-lightning:free/i));
  assert.ok(screen.getByText(/Recommended actions/i));
  assert.ok(screen.getAllByText(/Spa Ceylon/).length > 0);
  assert.equal(screen.queryByText(/Baseline recorded/i), null);
  assertNoUndefinedErrors();
});

test("a baseline report says so instead of inventing progress", async () => {
  mountReport(reportFixture({ baseline: true }));
  await waitFor(() => assert.ok(screen.getByText(/Competitor progress report/i)));
  assert.ok(screen.getByText(/Baseline recorded; run the check again to see progress\./i));
  assertNoUndefinedErrors();
});

test("the past-reports list renders every saved report", async () => {
  installFetchMock([["/api/competitors/reports", { json: REPORTS_LIST_RESPONSE }]]);
  render(createElement(CompetitorReportsPage));
  await waitFor(() => assert.ok(screen.getByText(/Competitor reports/i)));
  assert.ok(screen.getByText(/included/i));
  assert.ok(screen.getByText(/unavailable/i));
  assert.equal(screen.getAllByText(/Open →/i).length, 2);
  assertNoUndefinedErrors();
});

test("the past-reports list shows an explicit empty state", async () => {
  installFetchMock([["/api/competitors/reports", { json: { reports: [] } }]]);
  render(createElement(CompetitorReportsPage));
  await waitFor(() => assert.ok(screen.getByText(/No report yet/i)));
  assertNoUndefinedErrors();
});
