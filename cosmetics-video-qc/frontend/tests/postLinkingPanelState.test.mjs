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

test("MultiPlatformPostLinkingPanel survives parent re-renders with new predictions objects, resets on job change, merges newly linked, hides duplicate title and unlinked badges", async () => {
  const { fireEvent } = await import("@testing-library/react");
  installFetchMock([
    {
      match: /\/api\/prediction\/checkpoints/,
      response: () => ({
        body: {
          success: true,
          statusGrid: [
            { checkpoint: "24h", isLogged: false, jobStatus: "missed", dueAt: null, data: null },
            { checkpoint: "72h", isLogged: false, jobStatus: "missed", dueAt: null, data: null },
            { checkpoint: "7d", isLogged: false, jobStatus: "failed", dueAt: null, data: null },
            { checkpoint: "30d", isLogged: false, jobStatus: "pending", dueAt: null, data: null },
          ],
        },
      }),
    },
  ]);

  const makePreds = (igUrl = null) => ({
    tiktok: { id: "run-tt-1", platform: "tiktok", p25: 1000, p50: 2000, p75: 3000, publishedPostUrl: null },
    instagram: { id: "run-ig-1", platform: "instagram", p25: 1000, p50: 2000, p75: 3000, publishedPostUrl: igUrl },
    facebook: null,
    youtube: null,
  });

  const { container, rerender } = render(
    createElement(PostLinkingPanel, { jobId: "job-1", predictions: makePreds() }),
  );

  fireEvent.click(screen.getByTestId("link-platform-chip-tiktok"));
  const ttRow = await screen.findByTestId("post-linking-panel-tiktok");

  const urlInput = ttRow.querySelector('input[type="url"]');
  const dtInput = ttRow.querySelector('input[type="datetime-local"]');
  fireEvent.change(urlInput, { target: { value: "https://www.tiktok.com/@brand/video/123" } });
  fireEvent.change(dtInput, { target: { value: "2026-12-08T10:30" } });

  // Force multiple parent re-renders with brand-new predictions objects (same content)
  for (let i = 0; i < 3; i += 1) {
    rerender(createElement(PostLinkingPanel, { jobId: "job-1", predictions: makePreds() }));
  }

  assert.ok(screen.getByTestId("post-linking-panel-tiktok"), "TikTok row stays open after parent re-renders");
  assert.equal(screen.getByTestId("post-linking-panel-tiktok").querySelector('input[type="url"]').value, "https://www.tiktok.com/@brand/video/123");
  assert.equal(screen.getByTestId("post-linking-panel-tiktok").querySelector('input[type="datetime-local"]').value, "2026-12-08T10:30");

  // Embedded row must not draw a second "Video & Post Performance Linking" title
  const titles = container.textContent.match(/Video & Post Performance Linking/g) || [];
  assert.equal(titles.length, 1, "Only the outer panel renders the main title");

  // Unlinked run must not display missed / failed / pending job badges
  await waitFor(() => {
    const grid = screen.getByTestId("checkpoints-grid");
    assert.doesNotMatch(grid.textContent, /\b(missed|failed|retry|pending)\b/i);
  });

  // Merging a newly-linked platform adds it without wiping the open TikTok row
  rerender(createElement(PostLinkingPanel, { jobId: "job-1", predictions: makePreds("https://www.instagram.com/reel/NEW/") }));
  assert.ok(screen.getByTestId("post-linking-panel-tiktok"), "TikTok stays open when Instagram links");
  assert.ok(screen.getByTestId("post-linking-panel-instagram"), "Newly linked Instagram opens automatically");

  // Switching to a new job resets selection
  rerender(createElement(PostLinkingPanel, { jobId: "job-2", predictions: makePreds() }));
  assert.equal(screen.queryByTestId("post-linking-panel-tiktok"), null, "Selection resets on job change");
  assert.equal(screen.queryByTestId("post-linking-panel-instagram"), null, "Linked map resets on job change");
  assertNoUndefinedErrors();
});
