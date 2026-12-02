/**
 * The Bright Data fallback facts, read and rendered.
 *
 * The worker writes them into the job's details JSONB (there is no details
 * column on product_intel_store_scans). These tests pin the read shape, the
 * store join and the one sentence the Scan popup shows — including that a
 * budget refusal, which retrieves nothing, never gets the "retrieved" label.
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
const { render, screen, fireEvent, cleanup } = await import("@testing-library/react");
const ScanStoreNotice = (await import("../src/app/product-intel/ScanStoreNotice.jsx")).default;
const {
  brightDataOfJob,
  brightDataByStore,
  brightDataFacts,
  brightDataReason,
  usedFallback,
} = await import("../src/lib/productIntel/brightdata.js");
const { buildStoresView } = await import("../src/lib/productIntel/data.js");

installFetchMock();
const NOW = Date.parse("2026-12-02T10:00:00.000Z");

beforeEach(() => {
  cleanup();
  clearConsoleErrors();
});
after(() => cleanup());

const DETAILS = {
  brightdata: {
    pages_by_method: { direct: 3, brightdata_fallback: 6 },
    pages: [
      { page: 1, method: "direct" },
      { page: 4, method: "brightdata_fallback" },
    ],
    credits_reserved: 6,
    budget_remaining: 4494,
    monthly_ceiling: 4500,
    page_cap_reached: false,
    failure_reason: null,
    activated_by: "http_429_after_retry",
    requests: 6,
  },
};

test("the job details are normalised, including the numbers as numbers", () => {
  const info = brightDataOfJob({ id: "j1", details: DETAILS });
  assert.deepEqual(info.pages_by_method, { direct: 3, brightdata_fallback: 6 });
  assert.equal(info.credits_reserved, 6);
  assert.equal(info.budget_remaining, 4494);
  assert.equal(info.monthly_ceiling, 4500);
  assert.equal(info.page_cap_reached, false);
  assert.equal(info.activated_by, "http_429_after_retry");
  assert.equal(info.failure_reason, null);
});

test("a job without the summary has no fallback facts", () => {
  assert.equal(brightDataOfJob({ details: { progress: {} } }), null);
  assert.equal(brightDataOfJob({ details: null }), null);
  assert.equal(brightDataOfJob(null), null);
});

test("the newest job per store wins, like the rate limit", () => {
  const older = {
    id: "j-old",
    store_id: "s1",
    updated_at: "2026-12-01T09:00:00.000Z",
    details: { brightdata: { pages_by_method: { brightdata_fallback: 1 } } },
  };
  const newer = {
    id: "j-new",
    store_id: "s1",
    updated_at: "2026-12-02T09:00:00.000Z",
    details: DETAILS,
  };
  const byStore = brightDataByStore([older, newer]);
  assert.equal(byStore.s1.job_id, "j-new");
  assert.equal(byStore.s1.pages_by_method.brightdata_fallback, 6);
});

test("the facts name the pages, credits and budget left", () => {
  const info = brightDataOfJob({ details: DETAILS });
  assert.equal(
    brightDataFacts(info),
    "9 pages: 3 direct, 6 via Bright Data · 6 credits · 4,494 of 4,500 left",
  );
  assert.equal(usedFallback(info), true);
});

test("a budget refusal is not described as a retrieval", () => {
  const info = brightDataOfJob({
    details: {
      brightdata: {
        pages_by_method: {},
        credits_reserved: 0,
        budget_remaining: 0,
        monthly_ceiling: 4500,
        failure_reason: "brightdata_budget",
      },
    },
  });
  assert.equal(usedFallback(info), false);
  assert.equal(brightDataFacts(info), "");
  assert.equal(brightDataReason(info), "Bright Data monthly budget reached");
});

test("the page cap is stated, never hidden", () => {
  const info = brightDataOfJob({
    details: {
      brightdata: {
        pages_by_method: { direct: 0, brightdata_fallback: 40 },
        credits_reserved: 40,
        budget_remaining: 4460,
        monthly_ceiling: 4500,
        page_cap_reached: true,
      },
    },
  });
  assert.match(brightDataFacts(info), /page cap reached/);
});

test("a competitor reserve outcome keeps the same summary keys and wording", () => {
  const info = brightDataOfJob({
    details: {
      brightdata: {
        pages_by_method: { direct: 0, brightdata_fallback: 2 },
        pages: [{ page: 1, method: "brightdata_fallback" }],
        credits_reserved: 2,
        budget_remaining: 4498,
        monthly_ceiling: 4500,
        page_cap_reached: false,
        failure_reason: "brightdata_reserve",
        activated_by: "http_429_after_retry",
        requests: 2,
      },
    },
  });

  assert.deepEqual(Object.keys(info).sort(), [
    "activated_by",
    "budget_remaining",
    "credits_reserved",
    "failure_reason",
    "monthly_ceiling",
    "page_cap_reached",
    "pages",
    "pages_by_method",
    "requests",
  ]);
  assert.equal(info.failure_reason, "brightdata_reserve");
  assert.equal(
    brightDataFacts(info),
    "2 pages via Bright Data · 2 credits · 4,498 of 4,500 left",
  );
});

test("a competitor reserve failure renders through the same notice", () => {
  render(
    createElement(ScanStoreNotice, {
      latest: {
        status: "partial",
        note: "Bright Data reserve reached; kept for our own store",
        errors: [
          {
            class: "brightdata_reserve",
            message: "Bright Data reserve reached; kept for our own store",
          },
        ],
      },
      store: {
        id: "s1",
        domain: "shop1.lk",
        status: "partial",
        brightdata: brightDataOfJob({
          details: {
            brightdata: {
              pages_by_method: { direct: 0, brightdata_fallback: 2 },
              credits_reserved: 2,
              budget_remaining: 4498,
              monthly_ceiling: 4500,
              failure_reason: "brightdata_reserve",
            },
          },
        }),
      },
      now: NOW,
    }),
  );

  assert.match(
    screen.getByTestId("scan-brightdata-chip").textContent,
    /Retrieved via Bright Data fallback/,
  );
  assert.match(
    screen.getByTestId("scan-brightdata-facts").textContent,
    /2 pages via Bright Data/,
  );
  fireEvent.click(screen.getByText("Details"));
  assert.match(
    screen.getByTestId("scan-store-notice-detail").textContent,
    /Bright Data reserve reached; kept for our own store/,
  );
});

test("a reserve refused before any page never claims Bright Data was used", () => {
  const { container } = render(
    createElement(ScanStoreNotice, {
      latest: {
        status: "blocked",
        error_class: "http_429",
        note: "Bright Data reserve reached; kept for our own store",
        errors: [
          {
            class: "http_429",
            message: "blocked with HTTP 429 after 1 retries (waited 60s)",
          },
        ],
      },
      store: {
        id: "s1",
        domain: "shop1.lk",
        status: "blocked",
        brightdata: null,
      },
      now: NOW,
    }),
  );

  assert.equal(container.querySelector('[data-testid="scan-brightdata-chip"]'), null);
  fireEvent.click(screen.getByText("Details"));
  assert.match(
    screen.getByTestId("scan-store-notice-detail").textContent,
    /blocked with HTTP 429/,
  );
});

test("buildStoresView attaches the facts to the right store", () => {
  const view = buildStoresView({
    stores: [
      {
        id: "s1",
        domain: "cosmetics.lk",
        display_name: "Cosmetics.lk",
        is_own: true,
        is_enabled: true,
        platform: "shopify",
        extraction_route: "shopify_feed_country_lk",
      },
      {
        id: "s2",
        domain: "libertystore.lk",
        display_name: "Liberty",
        is_own: false,
        is_enabled: true,
        platform: "shopify",
        extraction_route: "shopify_feed",
      },
    ],
    jobs: [
      {
        id: "j1",
        store_id: "s1",
        scan_id: "scan-1",
        status: "complete",
        updated_at: "2026-12-02T09:00:00.000Z",
        details: DETAILS,
      },
    ],
  });
  assert.equal(view.stores[0].brightdata.credits_reserved, 6);
  assert.equal(view.stores[1].brightdata, null);
});

test("the scan notice says which fallback read the pages", () => {
  render(
    createElement(ScanStoreNotice, {
      latest: null,
      rateLimit: null,
      rateLimitedUntil: null,
      store: {
        id: "s1",
        domain: "cosmetics.lk",
        status: "complete",
        brightdata: brightDataOfJob({ details: DETAILS }),
      },
      now: NOW,
    }),
  );

  assert.match(screen.getByTestId("scan-brightdata-chip").textContent, /Retrieved via Bright Data fallback/);
  assert.match(
    screen.getByTestId("scan-brightdata-facts").textContent,
    /9 pages: 3 direct, 6 via Bright Data/,
  );
  assert.match(screen.getByTestId("scan-brightdata-facts").textContent, /4,494 of 4,500 left/);
});

test("a store that made no fallback request shows no bright data row", () => {
  const { container } = render(
    createElement(ScanStoreNotice, {
      latest: { status: "complete", errors: [] },
      store: { id: "s1", domain: "cosmetics.lk", status: "complete" },
      now: NOW,
    }),
  );
  assert.equal(container.querySelector('[data-testid="scan-brightdata-chip"]'), null);
});

test("the failure reason is behind Details, in plain words", () => {
  render(
    createElement(ScanStoreNotice, {
      latest: { status: "blocked", error_class: "brightdata_page_html", errors: [] },
      store: {
        id: "s1",
        domain: "cosmetics.lk",
        status: "blocked",
        brightdata: brightDataOfJob({
          details: {
            brightdata: {
              pages_by_method: { direct: 0, brightdata_fallback: 1 },
              credits_reserved: 1,
              budget_remaining: 4499,
              monthly_ceiling: 4500,
              failure_reason: "brightdata_page_html",
            },
          },
        }),
      },
      now: NOW,
    }),
  );

  fireEvent.click(screen.getByText("Details"));
  const detail = screen.getByTestId("scan-store-notice-detail");
  assert.match(detail.textContent, /Bright Data record had no page_html/);
});
