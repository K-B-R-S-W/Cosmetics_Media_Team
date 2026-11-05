/**
 * P4.1 hotfix guards — the competitors page must render on every tab.
 *
 * This is the regression test for the shipped crash: the page threw
 * "ReferenceError: checkCooldownMinutes is not defined" while rendering the Ad
 * Intelligence tab. Any thrown error fails the test, and so does a console.error that
 * mentions an undefined value (assertNoUndefinedErrors).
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
function mountPage({ ads = ADS_RESPONSE } = {}) {
  installFetchMock([
    ["/api/competitors/ads", { json: ads }],
    ["/api/competitors/check", { json: CHECK_CONFIG_RESPONSE }],
    ["/api/competitors?platform=", { json: POSTS_RESPONSE }],
  ]);
  return render(createElement(CompetitorIntelligencePage));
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
