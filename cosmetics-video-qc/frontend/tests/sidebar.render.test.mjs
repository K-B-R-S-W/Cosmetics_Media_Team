/**
 * P4.1 guards — the sidebar shows no identity.
 *
 * A session with an email and a full name exists, yet the sidebar must render only the
 * links, the system status card and the Sign out button: no address-like string and no
 * person's name. The session stays in the auth layer.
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

setupDom();
const { render, screen, waitFor, cleanup } = await import("@testing-library/react");
const NavLinks = (await import("../src/app/components/NavLinks.jsx")).default;
const SystemStatusBadge = (await import("../src/app/components/SystemStatusBadge.jsx")).default;

const EMAIL = "media@cosmetics.lk";
const FULL_NAME = "Media Team Lead";

function sessionMock() {
  return {
    auth: {
      getUser: async () => ({ data: { user: { email: EMAIL, user_metadata: { full_name: FULL_NAME } } } }),
      signOut: async () => ({ error: null }),
    },
  };
}

beforeEach(() => {
  cleanup();
  clearConsoleErrors();
  globalThis.__testSupabase = sessionMock();
  globalThis.__testPathname = "/competitors";
  installFetchMock([["/api/health", { json: { status: "ok" } }]]);
});
after(() => {
  cleanup();
  delete globalThis.__testSupabase;
  delete globalThis.__testPathname;
});

test("the sidebar renders no email or name when a session exists", async () => {
  const { container } = render(
    createElement("div", { className: "sidebar" },
      createElement(NavLinks),
      createElement(SystemStatusBadge)),
  );

  await waitFor(() => assert.ok(screen.getByRole("button", { name: /Sign out/i })));

  const text = container.textContent;
  assert.ok(text.length > 0);
  assert.equal(/@/.test(text), false, `the sidebar leaked an address: ${text}`);
  assert.equal(text.includes(EMAIL), false);
  assert.equal(text.includes(FULL_NAME), false);
  // The session is still readable by the auth layer, it is simply not displayed.
  const { data } = await globalThis.__testSupabase.auth.getUser();
  assert.equal(data.user.email, EMAIL);
  assertNoUndefinedErrors();
});

test("the sidebar keeps its links and the system status card", async () => {
  render(
    createElement("div", { className: "sidebar" },
      createElement(NavLinks),
      createElement(SystemStatusBadge)),
  );
  await waitFor(() => assert.ok(screen.getByText(/SYSTEM ONLINE/i)));
  for (const label of ["Dashboard", "Analyzer", "Competitor Intel", "Settings"]) {
    assert.ok(screen.getByText(label), `${label} link missing`);
  }
  assert.ok(screen.getByRole("button", { name: /Sign out/i }));
  assertNoUndefinedErrors();
});
