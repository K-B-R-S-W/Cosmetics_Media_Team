import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import {
  setupDom,
  installFetchMock,
  assertNoUndefinedErrors,
  clearConsoleErrors,
} from "./support/dom.mjs";

setupDom();
const { render, screen, waitFor, cleanup } = await import("@testing-library/react");
const PostLinkingPanel = (await import("../src/app/components/PostLinkingPanel.jsx")).default;

const ROOT = path.resolve(import.meta.dirname, "..");
const analyzerSrc = fs.readFileSync(path.join(ROOT, "src/app/analyzer/page.jsx"), "utf8");
const panelSrc = fs.readFileSync(path.join(ROOT, "src/app/components/PostLinkingPanel.jsx"), "utf8");

beforeEach(() => {
  cleanup();
  clearConsoleErrors();
  installFetchMock([
    {
      match: /\/api\/prediction\/checkpoints/,
      json: { success: true, statusGrid: [] },
    },
  ]);
});

after(() => {
  cleanup();
});

test("PostLinkingPanel renders empty required datetime input and platform badge for tiktok", async () => {
  const { container } = render(
    createElement(PostLinkingPanel, {
      predictionRunId: "run-tt-1",
      jobId: "job-tt-1",
      platform: "tiktok",
      predictedP50: 15000,
    }),
  );

  await waitFor(() => assert.ok(screen.getByTestId("linking-platform-badge")));
  assert.equal(screen.getByTestId("linking-platform-badge").textContent, "TikTok");

  const dtInput = container.querySelector('input[type="datetime-local"]');
  assert.ok(dtInput, "Expected datetime-local input");
  assert.equal(dtInput.value, "");
  assert.equal(dtInput.required, true);
  assertNoUndefinedErrors();
});

test("PostLinkingPanel resets link state and platform badge when switching reports", async () => {
  const { container, rerender } = render(
    createElement(PostLinkingPanel, {
      predictionRunId: "run-a",
      jobId: "job-a",
      platform: "instagram",
      initialUrl: "https://www.instagram.com/reel/REPORT_A/",
      initialLinkedAt: "2026-12-01T10:00:00.000Z",
      predictedP50: 12000,
    }),
  );

  await waitFor(() => assert.ok(container.textContent.includes("https://www.instagram.com/reel/REPORT_A/")));
  assert.equal(screen.getByTestId("linking-platform-badge").textContent, "Instagram");

  rerender(
    createElement(PostLinkingPanel, {
      predictionRunId: "run-b",
      jobId: "job-b",
      platform: "tiktok",
      initialUrl: null,
      initialLinkedAt: null,
      predictedP50: 20000,
    }),
  );

  await waitFor(() => assert.equal(screen.getByTestId("linking-platform-badge").textContent, "TikTok"));
  assert.equal(container.textContent.includes("https://www.instagram.com/reel/REPORT_A/"), false);
  const dtInput = container.querySelector('input[type="datetime-local"]');
  assert.ok(dtInput, "Expected unlinked form datetime-local input after switching to unlinked report");
  assert.equal(dtInput.value, "");
  assert.equal(dtInput.required, true);
  assertNoUndefinedErrors();
});

test("analyzer/page.jsx passes report-scoped key and predictions, and PostLinkingPanel anchors publishedAt empty", () => {
  const match = analyzerSrc.match(/<PostLinkingPanel[\s\S]*?\/>/);
  assert.ok(match, "Expected <PostLinkingPanel ... /> in analyzer/page.jsx");
  const jsx = match[0];
  assert.match(jsx, /\bkey=\{/, "PostLinkingPanel must have a key prop so state never carries over between saved reports");
  assert.match(jsx, /\bpredictions=\{/, "PostLinkingPanel must receive the per-platform predictions map");
  assert.match(panelSrc, /\[publishedAt, setPublishedAt\] = useState\(""\)/);
  assert.doesNotMatch(panelSrc, /getDefaultPublishDateTime/);
});
