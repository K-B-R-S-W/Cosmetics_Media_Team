/**
 * W8 payload guard: the Analyzer must send exactly the same /api/analyze body it
 * has always sent. This renders the real form, toggles the optional checks and the
 * platform chips, and asserts the whole JSON body key-by-key, so a presentation-only
 * refactor cannot silently change what the worker is asked to run.
 */
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { setupDom, installFetchMock, clearConsoleErrors } from "./support/dom.mjs";

setupDom();
const { render, screen, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const AnalyzerPage = (await import("../src/app/analyzer/page.jsx")).default;

const ALL_PLATFORMS = ["tiktok", "instagram", "facebook", "youtube"];

class FakeXHR {
  constructor() {
    this.upload = {};
    this.status = 0;
  }

  open() {}

  setRequestHeader() {}

  send() {
    this.status = 200;
    if (this.upload.onprogress) {
      this.upload.onprogress({ lengthComputable: true, loaded: 1, total: 1 });
    }
    if (this.onload) this.onload();
  }
}

let originalXHR;

beforeEach(() => {
  cleanup();
  clearConsoleErrors();
  originalXHR = globalThis.XMLHttpRequest;
  globalThis.XMLHttpRequest = FakeXHR;
});

after(() => {
  cleanup();
  globalThis.XMLHttpRequest = originalXHR;
});

function mountAnalyzer() {
  const calls = installFetchMock([
    ["/api/analyze/history", { json: { jobs: [] } }],
    ["/api/analyze/active", { json: { jobs: [] } }],
    ["/api/settings/qc-ai-findings", { json: { state: "off" } }],
    ["/api/analyze/upload-url", {
      json: {
        uploadUrl: "https://upload.invalid/video",
        contentType: "video/mp4",
        jobId: "job-payload",
        videoId: "video-payload",
        filename: "payload-check.mp4",
        path: "uploads/payload-check.mp4",
        maxUploadMb: 300,
      },
    }],
    [/\/api\/analyze\/job-payload\/status/, { json: { status: "failed", error: "test stops here" } }],
    ["/api/analyze", { json: { jobId: "job-payload", videoId: "video-payload" } }],
  ]);
  render(createElement(AnalyzerPage));
  return calls;
}

function dropVideo() {
  const file = new File(["payload"], "payload-check.mp4", { type: "video/mp4" });
  fireEvent.drop(screen.getByTestId("upload-dropzone"), {
    dataTransfer: { files: [file] },
  });
  return file;
}

async function clickRunAndReadBody(calls, file) {
  fireEvent.click(screen.getByTestId("run-analysis"));
  await waitFor(() => {
    assert.ok(
      calls.some((call) => call.url === "/api/analyze" && call.method === "POST"),
      "the analyzer must POST /api/analyze",
    );
  });
  const post = calls.find((call) => call.url === "/api/analyze" && call.method === "POST");
  return { payload: JSON.parse(post.body), fileSize: file.size };
}

test("no optional checks and no platform choice sends all platforms and an empty check list", async () => {
  const calls = mountAnalyzer();
  const file = dropVideo();
  const { payload } = await clickRunAndReadBody(calls, file);

  assert.deepEqual(payload, {
    jobId: "job-payload",
    videoId: "video-payload",
    filename: "payload-check.mp4",
    storagePath: "uploads/payload-check.mp4",
    fileSize: file.size,
    platforms: ALL_PLATFORMS,
    optionalChecks: [],
    allowDuplicate: false,
  });
});

test("one optional check sends exactly that allow-listed id", async () => {
  const calls = mountAnalyzer();
  const file = dropVideo();
  fireEvent.click(screen.getByTestId("optional-check-true_peak_headroom"));
  const { payload } = await clickRunAndReadBody(calls, file);

  assert.deepEqual(payload, {
    jobId: "job-payload",
    videoId: "video-payload",
    filename: "payload-check.mp4",
    storagePath: "uploads/payload-check.mp4",
    fileSize: file.size,
    platforms: ALL_PLATFORMS,
    optionalChecks: ["true_peak_headroom"],
    allowDuplicate: false,
  });
});

test("both optional checks and a chosen platform keep the same keys and allow-list order", async () => {
  const calls = mountAnalyzer();
  const file = dropVideo();
  fireEvent.click(screen.getByTestId("optional-check-duration_limit"));
  fireEvent.click(screen.getByTestId("optional-check-true_peak_headroom"));
  fireEvent.click(screen.getByRole("button", { name: "TikTok" }));
  const { payload } = await clickRunAndReadBody(calls, file);

  assert.deepEqual(payload, {
    jobId: "job-payload",
    videoId: "video-payload",
    filename: "payload-check.mp4",
    storagePath: "uploads/payload-check.mp4",
    fileSize: file.size,
    platforms: ["tiktok"],
    optionalChecks: ["true_peak_headroom", "duration_limit"],
    allowDuplicate: false,
  });
});
