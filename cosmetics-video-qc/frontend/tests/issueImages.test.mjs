import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { setupDom, clearConsoleErrors } from "./support/dom.mjs";
import { attachIssueImages, mapFindingRow } from "../src/lib/reportMapping.js";

setupDom();
const { render, screen, fireEvent, cleanup } = await import("@testing-library/react");
const ReportFindingsSection = (await import("../src/app/analyzer/components/ReportFindingsSection.jsx")).default;
const ReportVerdictSection = (await import("../src/app/analyzer/components/ReportVerdictSection.jsx")).default;

beforeEach(() => {
  cleanup();
  clearConsoleErrors();
});
after(() => cleanup());

const IMAGE = "data:image/jpeg;base64,AAAA";
const row = { title: "Wrong website", description: "x.lk at 30.0 s", severity: "MUST_FIX", timestamp_start: 30, timestamp_end: 32.5 };
const item = { ...row, evidence: { status: "measured", values: { image_key: "k1" } } };

test("a findings row without evidence gets the picture of its report item", () => {
  const [found] = attachIssueImages([mapFindingRow(row, 0)], [item], { k1: IMAGE });
  assert.equal(found.image, IMAGE);
});

test("old reports, other issues and unsafe values get no picture", () => {
  const findings = [mapFindingRow(row, 0)];
  assert.equal(attachIssueImages(findings, [item], undefined)[0].image, undefined);
  assert.equal(attachIssueImages(findings, undefined, { k1: IMAGE })[0].image, undefined);
  assert.equal(attachIssueImages(findings, [item], { k1: "https://example.com/a.jpg" })[0].image, undefined);
  const other = [mapFindingRow({ ...row, timestamp_start: 5 }, 0)];
  assert.equal(attachIssueImages(other, [item], { k1: IMAGE })[0].image, undefined);
});

test("the card shows the picture, enlarges it and closes on Esc", () => {
  const findings = [
    { ...mapFindingRow(row, 0), image: IMAGE },
    mapFindingRow({ title: "Loudness", description: "low", severity: "RECOMMENDED" }, 1),
  ];
  render(createElement(ReportFindingsSection, { reportData: { findings, quality: null } }));
  assert.equal(screen.getAllByTestId("finding-card").length, 2);
  assert.equal(screen.getAllByTestId("finding-image-button").length, 1);
  assert.equal(screen.queryByTestId("finding-image-dialog"), null);
  fireEvent.click(screen.getByTestId("finding-image-button"));
  assert.ok(screen.getByTestId("finding-image-dialog"));
  fireEvent.keyDown(document, { key: "Escape" });
  assert.equal(screen.queryByTestId("finding-image-dialog"), null);
});

test("one earlier video reads as plain words without a streak chip", () => {
  render(createElement(ReportVerdictSection, {
    reportData: { verdict: "READY", findings: [] },
    verdictView: { label: "Passed", tone: "pass" },
    verdictColors: { color: "", background: "", bg: "", border: "" }, reportIsDegraded: false, degradedCount: 0,
    unavailableNames: [], unavailableReasons: {}, intelligenceNotes: [], presenterNotes: [],
    repeatingPresenters: [{
      personId: "p", message: "Same presenter detected.", recentCount: 1, recentWindow: 1, inARow: 1,
      earlierVideos: [{ filename: "a.mp4", date: "2026-12-08" }],
    }],
  }));
  assert.equal(screen.getByTestId("presenter-seen-chip").textContent, "Also in your previous video");
  assert.equal(screen.queryByTestId("presenter-streak-chip"), null);
});
