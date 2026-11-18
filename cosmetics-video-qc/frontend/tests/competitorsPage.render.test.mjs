/**
 * P4.1 hotfix guards — the competitors page must render on every tab.
 *
 * This is the regression test for the shipped crash: the page threw
 * "ReferenceError: checkCooldownMinutes is not defined" while rendering the Ad
 * Intelligence tab. Any thrown error fails the test, and so does a console.error that
 * mentions an undefined value (assertNoUndefinedErrors).
 */
import test, { after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import {
  setupDom,
  installFetchMock,
  assertNoUndefinedErrors,
  clearConsoleErrors,
} from "./support/dom.mjs";
import {
  POSTS_RESPONSE,
  ADS_RESPONSE,
  ADS_EMPTY_RESPONSE,
  CHECK_CONFIG_RESPONSE,
} from "./support/fixtures.mjs";

setupDom();
const { render, screen, fireEvent, waitFor, cleanup, within } = await import("@testing-library/react");
const CompetitorIntelligencePage = (await import("../src/app/competitors/page.jsx")).default;

beforeEach(() => {
  // RTL's automatic cleanup only registers with a global afterEach, which node:test
  // does not provide, so each test starts from an empty document.
  cleanup();
  clearConsoleErrors();
});
after(() => cleanup());

/** Mount the page with the API routes it calls stubbed (ads last so it can vary). */
function mountPage({ ads = ADS_RESPONSE, posts = POSTS_RESPONSE } = {}) {
  const calls = installFetchMock([
    ["/api/competitors/profiles", { json: { success: true, enqueued: 1, runId: "profile-run", status: "QUEUED" } }],
    ["/api/competitors/ads", { json: ads }],
    ["/api/competitors/check", { json: CHECK_CONFIG_RESPONSE }],
    ["/api/competitors?platform=", ({ url }) => {
      // The real route filters server-side by ?platform=, so the fake does too.
      const platform = (new URL(url, "http://localhost").searchParams.get("platform") || "all").toLowerCase();
      const filtered = platform === "all"
        ? posts
        : { ...posts, posts: (posts.posts || []).filter((post) => String(post.platform || "").toLowerCase() === platform) };
      return { json: filtered };
    }],
  ]);
  return { calls, ...render(createElement(CompetitorIntelligencePage)) };
}

async function openAdsTab() {
  fireEvent.click(screen.getByRole("button", { name: /Ad Intelligence & Creative Library/i }));
  await waitFor(() => assert.ok(screen.getByText(/ACTIVE CAMPAIGNS/i)));
}

test("the organic tab renders the captured posts", async () => {
  mountPage();
  await waitFor(() => assert.ok(screen.getByText(/New turmeric glow serum for the festive season/i)));
  assert.ok(screen.getByText(/Three-step night routine/i));
  assert.ok(screen.getByText(/SOCIAL FEED MONITOR/i));
  assertNoUndefinedErrors();
});

test("Refresh followers shows the estimated cost and queues a profiles run", async () => {
  const { calls } = mountPage();
  await waitFor(() => assert.ok(screen.getByTestId("refresh-followers")));
  fireEvent.click(screen.getByTestId("refresh-followers"));

  const dialog = await screen.findByTestId("refresh-followers-dialog");
  assert.match(within(dialog).getByTestId("refresh-followers-estimate").textContent, /\$0\.40/);
  assert.match(dialog.textContent, /Apify credit/);
  assert.match(dialog.textContent, /60 active accounts/);
  assert.equal(within(dialog).getByTestId("refresh-followers-confirm").textContent, "Refresh followers");

  fireEvent.click(within(dialog).getByTestId("refresh-followers-confirm"));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(screen.queryByTestId("refresh-followers-dialog"), null);
  assert.ok(calls.some((call) => call.url.includes("/api/competitors/profiles") && call.method === "POST"));
  assertNoUndefinedErrors();
});

test("the Ad Intelligence tab renders the captured ads with data", async () => {
  mountPage();
  await openAdsTab();
  await waitFor(() => assert.ok(screen.getByText(/Turmeric glow serum — festive launch/i)));
  assert.ok(screen.getByText(/Night routine bundle/i));
  assert.ok(screen.getByText(/PLATFORMS WITH DATA/i));
  assertNoUndefinedErrors();
});

test("the Ad Intelligence tab renders its empty state", async () => {
  mountPage({ ads: ADS_EMPTY_RESPONSE });
  await openAdsTab();
  await waitFor(() => assert.ok(screen.getByText(/No Competitor Ads Captured Yet/i)));
  assertNoUndefinedErrors();
});

test("the TikTok filter shows the labelled empty state", async () => {
  mountPage();
  await openAdsTab();
  fireEvent.click(screen.getByRole("button", { name: /TikTok ads \(partial\)/i }));
  await waitFor(() =>
    assert.ok(screen.getByText(/No TikTok ads found for our competitors/i)),
  );
  assert.ok(screen.getAllByText(/does not publish a full ad list for Sri Lanka/i).length >= 1);
  assertNoUndefinedErrors();
});

test("the Check progress popup opens with the cooldown from the shared constant", async () => {
  mountPage();
  await openAdsTab();
  fireEvent.click(screen.getByRole("button", { name: /^Check progress \(all \d+\)$/i }));
  await waitFor(() => assert.ok(screen.getByText(/Ads per competitor/i)));
  // 60 minutes comes from lib/competitorCheck.js — the value the crash replaced.
  assert.ok(screen.getByText(/a competitor checked in the last 60 minutes is refused/i));
  assertNoUndefinedErrors();
});

test("the Details modal opens for an ad and closes again", async () => {
  mountPage();
  await openAdsTab();
  await waitFor(() => assert.ok(screen.getByText(/Turmeric glow serum — festive launch/i)));
  fireEvent.click(screen.getAllByRole("button", { name: /^Details$/i })[0]);
  const dialog = await screen.findByRole("dialog");
  assert.ok(within(dialog).getByText(/Not provided for Sri Lanka/i));
  // P4.2 STEP 4: the technical rows are collapsed by default; the header and the copy
  // card are what the dialog opens with.
  assert.ok(within(dialog).getByRole("heading", { level: 2 }));
  assert.ok(within(dialog).getByRole("button", { name: /Technical details/i }));
  assert.equal(within(dialog).queryByText(/Page id/i), null);
  fireEvent.click(screen.getByLabelText(/Close details/i));
  await waitFor(() => assert.equal(screen.queryByRole("dialog"), null));
  assertNoUndefinedErrors();
});

test("the competitor picker opens and lists the options", async () => {
  mountPage();
  await openAdsTab();
  await waitFor(() => assert.ok(screen.getByText(/Turmeric glow serum — festive launch/i)));
  fireEvent.click(screen.getByLabelText(/^Competitors: /i));
  await waitFor(() => assert.ok(screen.getAllByRole("option").length >= 2));
  // "All competitors" is the default, so the bulk action offers to clear the selection.
  assert.ok(screen.getByRole("button", { name: /^Clear$/i }));
  assertNoUndefinedErrors();
});

test("P6: the organic cards never print -1, raw ISO or run-together hashtags", async () => {
  mountPage();
  await waitFor(() => assert.ok(screen.getByText(/New turmeric glow serum/i)));
  const text = document.body.textContent;
  assert.doesNotMatch(text, /-1/);
  assert.doesNotMatch(text, /2026-10-04T18:29:32/);
  assert.match(text, /4 Oct 2026/);
  assert.match(text, /#skincare #microneedling #prp/);
  assert.doesNotMatch(text, /skincaremicroneedlingprp/);
  assert.match(text, /No public metrics/);
  assert.match(text, /Scan finished:/);
  assertNoUndefinedErrors();
});

test("P6: the schedule and last sync are the real values, in Sri Lanka time", async () => {
  // The fixture's last sync is 5 Nov 2026. Freeze the clock to the next day so
  // the 8-day stale-sync banner does not (correctly) hide the schedule text as
  // the calendar advances.
  mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-11-06T00:00:00Z").getTime(),
  });
  try {
    mountPage();
    await waitFor(() => assert.ok(screen.getByText(/Next scan: Sunday, early morning \(Sri Lanka time\)/i)));
    assert.match(document.body.textContent, /5 Nov 2026, 19:49 \(Sri Lanka time\)/);
    assert.doesNotMatch(document.body.textContent, /Nightly/i);
    assertNoUndefinedErrors();
  } finally {
    mock.timers.reset();
  }
});

test("P6: an empty YouTube tab explains that no channel is configured", async () => {
  mountPage({
    posts: {
      ...POSTS_RESPONSE,
      platformCounts: { instagram: 1, tiktok: 1, youtube: 0, facebook: 1 },
      platformRows: { instagram: 16, tiktok: 16, youtube: 0, facebook: 15 },
      posts: POSTS_RESPONSE.posts.filter((post) => post.platform !== "youtube"),
    },
  });
  await waitFor(() => assert.ok(screen.getByText(/New turmeric glow serum/i)));
  fireEvent.click(screen.getByRole("button", { name: /YOUTUBE/i }));
  await waitFor(() => assert.match(screen.getByTestId("empty-reason").textContent, /No YouTube channel link configured/i));
  assertNoUndefinedErrors();
});

test("P6: an empty Facebook tab explains a failed scan", async () => {
  mountPage({
    posts: {
      ...POSTS_RESPONSE,
      platformCounts: { instagram: 1, tiktok: 1, youtube: 1, facebook: 0 },
      platformRows: { instagram: 16, tiktok: 16, youtube: 0, facebook: 15 },
      posts: POSTS_RESPONSE.posts.filter((post) => post.platform !== "facebook"),
    },
  });
  await waitFor(() => assert.ok(screen.getByText(/New turmeric glow serum/i)));
  fireEvent.click(screen.getByRole("button", { name: /FACEBOOK/i }));
  await waitFor(() => assert.match(screen.getByTestId("empty-reason").textContent, /Scan failed: provider timeout/i));
  assertNoUndefinedErrors();
});

test("P6: a stale last sync shows the amber scheduler note", async () => {
  mountPage({
    posts: {
      ...POSTS_RESPONSE,
      lastSync: "2026-10-01T00:00:00Z",
      lastRun: "2026-10-01T00:00:00Z",
    },
  });
  await waitFor(() => assert.ok(screen.getByTestId("stale-sync-note")));
  assert.match(screen.getByTestId("stale-sync-note").textContent, /scheduler may not be running/i);
  assertNoUndefinedErrors();
});
