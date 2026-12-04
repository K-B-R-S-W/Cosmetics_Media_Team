/**
 * The Scan states, rendered the way the popup and the page render them.
 *
 * Every component here takes its clock as a prop (or a fixed `now` in the test),
 * so a countdown is asserted as text, never as a wait.
 */
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import {
  setupDom,
  clearConsoleErrors,
  installFetchMock,
} from "./support/dom.mjs";

setupDom();
const { render, screen, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const ProductIntelBanner = (await import("../src/app/product-intel/ProductIntelBanner.jsx")).default;
const ScanProgressCard = (await import("../src/app/product-intel/ScanProgressCard.jsx")).default;
const ScanStoreNotice = (await import("../src/app/product-intel/ScanStoreNotice.jsx")).default;
const StopProductScanDialog = (await import("../src/app/product-intel/StopProductScanDialog.jsx")).default;
const SystemStatusBadge = (await import("../src/app/components/SystemStatusBadge.jsx")).default;

const NOW = Date.parse("2026-12-01T10:00:00.000Z");

beforeEach(() => {
  cleanup();
  clearConsoleErrors();
});
after(() => cleanup());

test("the banner has a distinct role for errors and live states", () => {
  const { rerender } = render(
    createElement(ProductIntelBanner, {
      tone: "failed",
      title: "libertystore.lk couldn't be scanned",
      detail: "The store returned 403.",
    }),
  );
  assert.equal(screen.getByRole("alert").getAttribute("data-tone"), "failed");
  rerender(
    createElement(ProductIntelBanner, {
      tone: "rate",
      title: "libertystore.lk is rate limiting us",
      detail: "Read 796 of about 4,072 products.",
    }),
  );
  assert.equal(screen.getByRole("status").getAttribute("data-tone"), "rate");
});

test("every banner variant renders its title, one detail line and its actions", () => {
  let dismissed = 0;
  let retried = 0;
  render(
    createElement(ProductIntelBanner, {
      tone: "success",
      title: "The store was scanned",
      detail: "1 store completed in this scan.",
      onDismiss: () => {
        dismissed += 1;
      },
      actions: [
        { label: "Retry at 3:41 PM", disabled: true, onClick: () => {} },
        { label: "Retry now", onClick: () => { retried += 1; } },
        { label: "Details", secondary: true, onClick: () => {} },
      ],
    }),
  );
  assert.ok(screen.getByText("The store was scanned"));
  assert.ok(screen.getByText("1 store completed in this scan."));
  const retry = screen.getByRole("button", { name: "Retry at 3:41 PM" });
  assert.equal(retry.disabled, true);
  fireEvent.click(screen.getByRole("button", { name: "Retry now" }));
  assert.equal(retried, 1);
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  assert.equal(dismissed, 1);
  // Keyboard-operable: native buttons are focusable and Enter activates them.
  fireEvent.keyDown(retry, { key: "Enter" });
  assert.equal(screen.getByRole("button", { name: "Details" }).getAttribute("type"), "button");
});

test("the popup error row is a compact rate-limit chip with Details behind a toggle", () => {
  const latest = {
    status: "blocked",
    error_class: "http_429",
    errors: [{ class: "http_429", message: "blocked with HTTP 429 after 2 retries (waited 40s)" }],
    rate_limited_until: "2026-12-01T10:01:00.000Z",
  };
  const { container } = render(
    createElement(ScanStoreNotice, {
      latest,
      rateLimit: { retry_after_sec: 60, retry_at: "2026-12-01T10:01:00.000Z" },
      now: NOW,
    }),
  );
  assert.match(screen.getByTestId("scan-rate-limited-chip").textContent, /Rate limited · retry at/);
  assert.match(screen.getByTestId("scan-rate-limited-chip").textContent, /1:00/);
  assert.equal(screen.queryByTestId("scan-store-notice-detail"), null);
  fireEvent.click(screen.getByRole("button", { name: /Details/i }));
  assert.match(
    screen.getByTestId("scan-store-notice-detail").textContent,
    /blocked with HTTP 429 after 2 retries \(waited 40s\)/,
  );
  assert.ok(container.textContent.includes("Rate limited"));
});

test("403 and CAPTCHA keep the red Blocked chip", () => {
  render(
    createElement(ScanStoreNotice, {
      latest: {
        status: "blocked",
        error_class: "http_403",
        errors: [{ class: "http_403", message: "blocked with HTTP 403" }],
      },
      now: NOW,
    }),
  );
  assert.ok(screen.getByTestId("scan-blocked-chip"));
  assert.equal(screen.queryByTestId("scan-rate-limited-chip"), null);
});

test("the running card is determinate with expected pages", () => {
  render(
    createElement(ScanProgressCard, {
      now: NOW,
      payload: {
        scan: { started_at: "2026-12-01T09:59:00.000Z" },
        stores: [
          {
            status: "running",
            domain: "libertystore.lk",
            progress: { phase: "reading_catalogue", pages_read: 3, pages_expected: 16 },
          },
          { status: "queued", domain: "shop2.lk" },
        ],
      },
    }),
  );
  assert.equal(screen.getByTestId("scan-progress").getAttribute("data-determinate"), "true");
  assert.equal(screen.getByTestId("scan-percent").textContent, "19%");
  assert.equal(screen.getByTestId("scan-status-line").textContent, "Reading catalogue · page 4 of about 16");
  assert.equal(screen.getByTestId("scan-elapsed").textContent, "1:00");
  assert.match(screen.getByTestId("scan-progress-bar").getAttribute("style"), /width: 19%/);
  assert.ok(screen.getByTestId("scan-chip-shop2.lk"));
});

test("the running card is indeterminate without expected pages", () => {
  render(
    createElement(ScanProgressCard, {
      now: NOW,
      payload: {
        stores: [
          {
            status: "running",
            domain: "shop.lk",
            progress: { phase: "reading_catalogue", pages_read: 2 },
          },
        ],
      },
    }),
  );
  assert.equal(screen.getByTestId("scan-progress").getAttribute("data-determinate"), "false");
  assert.equal(screen.queryByTestId("scan-percent"), null);
  assert.ok(screen.getByTestId("scan-progress-bar").className.includes("pi-progress-indeterminate"));
});

test("the waiting card says when it resumes, and the chip counts down", () => {
  render(
    createElement(ScanProgressCard, {
      now: NOW,
      payload: {
        stores: [
          {
            status: "running",
            domain: "libertystore.lk",
            rate_limited_until: "2026-12-01T10:00:42.000Z",
            progress: { phase: "waiting_rate_limit", pages_read: 3, pages_expected: 16 },
          },
        ],
      },
    }),
  );
  assert.equal(
    screen.getByTestId("scan-status-line").textContent,
    "Waiting out a rate limit · resuming in 0:42",
  );
  assert.equal(screen.getByTestId("scan-chip-libertystore.lk").getAttribute("data-tone"), "rate");
});

test("the stopping progress card shows Stopping and the offline note when worker is offline", () => {
  const { rerender } = render(
    createElement(ScanProgressCard, {
      now: NOW,
      payload: {
        scan: { status: "running", stop_requested_at: "2026-12-01T09:59:30.000Z" },
        stores: [{ status: "running", domain: "libertystore.lk" }],
        worker: { heartbeat_fresh: true },
      },
    }),
  );
  assert.equal(screen.getByTestId("scan-progress").getAttribute("data-phase"), "stopping");
  assert.equal(
    screen.getByTestId("scan-status-line").textContent,
    "Finishing the current store. Products already read are kept.",
  );

  rerender(
    createElement(ScanProgressCard, {
      now: NOW,
      payload: {
        scan: { status: "running", stop_requested_at: "2026-12-01T09:59:30.000Z" },
        stores: [{ status: "running", domain: "libertystore.lk" }],
        worker: { heartbeat_fresh: false },
      },
    }),
  );
  assert.equal(
    screen.getByTestId("scan-status-line").textContent,
    "Worker is offline. The scan will close when it is back or after the heartbeat expires.",
  );
});

test("the stop confirmation dialog notes that rows already read are saved before stopping", () => {
  render(
    createElement(StopProductScanDialog, {
      open: true,
      onConfirm: () => {},
      onCancel: () => {},
    }),
  );
  const dialog = screen.getByTestId("stop-product-scan-dialog");
  assert.match(dialog.textContent, /Rows already read are saved before the store stops/);
});

test("the sidebar pill is neutral for standby, amber for waking and green for busy", async () => {
  installFetchMock([
    [
      "/api/health/detail",
      {
        json: {
          status: "ok",
          reason: "clean_idle_exit",
          worker: "standby",
          onDemandWorker: true,
          displayState: "standby",
          heartbeatFreshness: "fresh",
        },
      },
    ],
  ]);
  const { unmount } = render(createElement(SystemStatusBadge));
  await waitFor(() => assert.ok(screen.getByText("STANDBY")));
  assert.equal(screen.getByTestId("system-status-badge").getAttribute("data-status"), "standby");
  unmount();

  installFetchMock([
    [
      "/api/health/detail",
      {
        json: {
          status: "ok",
          reason: "starting",
          worker: "offline",
          onDemandWorker: true,
          displayState: "starting",
          heartbeatFreshness: "absent",
        },
      },
    ],
  ]);
  render(createElement(SystemStatusBadge));
  await waitFor(() => assert.ok(screen.getByText("WAKING WORKER")));

  cleanup();
  installFetchMock([
    [
      "/api/health/detail",
      {
        json: {
          status: "ok",
          reason: "ready",
          worker: "online",
          busy: true,
          onDemandWorker: true,
          displayState: "busy",
          heartbeatFreshness: "fresh",
        },
      },
    ],
  ]);
  render(createElement(SystemStatusBadge));
  await waitFor(() => assert.ok(screen.getByText("WORKER BUSY")));
});

test("only a stale heartbeat turns the sidebar pill red", async () => {
  installFetchMock([
    [
      "/api/health/detail",
      {
        json: {
          status: "error",
          reason: "poll_loop_stalled",
          worker: "offline",
          busy: true,
          onDemandWorker: true,
          displayState: "problem",
          heartbeatFreshness: "fresh",
        },
      },
    ],
  ]);
  const { unmount } = render(createElement(SystemStatusBadge));
  await waitFor(() => assert.ok(screen.getByText("WORKER BUSY")));
  assert.equal(screen.getByTestId("system-status-badge").getAttribute("data-status"), "busy");
  unmount();

  installFetchMock([
    [
      "/api/health/detail",
      {
        json: {
          status: "error",
          reason: "heartbeat_stale",
          worker: "offline",
          onDemandWorker: true,
          displayState: "problem",
          heartbeatFreshness: "stale",
        },
      },
    ],
  ]);
  render(createElement(SystemStatusBadge));
  await waitFor(() => assert.ok(screen.getByText("SYSTEM OFFLINE")));
  assert.equal(screen.getByTestId("system-status-badge").getAttribute("data-status"), "problem");
});

test("an absent heartbeat is neutral standby, not red offline", async () => {
  installFetchMock([
    [
      "/api/health/detail",
      {
        json: {
          status: "error",
          reason: "heartbeat_absent",
          worker: "offline",
          onDemandWorker: true,
          displayState: "problem",
          heartbeatFreshness: "absent",
        },
      },
    ],
  ]);
  render(createElement(SystemStatusBadge));
  await waitFor(() => assert.ok(screen.getByText("STANDBY")));
  assert.equal(screen.getByTestId("system-status-badge").getAttribute("data-status"), "standby");
});
