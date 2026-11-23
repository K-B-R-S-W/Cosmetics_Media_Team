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
const { render, screen, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const PasswordCard = (await import("../src/app/settings/PasswordCard.jsx")).default;

const EMAIL = "media@cosmetics.lk";
const GOOD = "analyser-glow-26";

function mockSupabase(result = { error: null }) {
  const calls = { updateUser: [] };
  globalThis.__testSupabase = {
    auth: {
      getUser: async () => ({ data: { user: { email: EMAIL } } }),
      updateUser: async (payload) => {
        calls.updateUser.push(payload);
        return { data: { user: { email: EMAIL } }, ...result };
      },
      signOut: async () => ({ error: null }),
    },
  };
  return calls;
}

function fill(container, password, confirm) {
  fireEvent.change(container.querySelector("#settings-new-password"), { target: { value: password } });
  fireEvent.change(container.querySelector("#settings-confirm-password"), { target: { value: confirm } });
}

function submit() {
  fireEvent.click(screen.getByTestId("password-submit"));
}

beforeEach(() => {
  cleanup();
  clearConsoleErrors();
  installFetchMock([]);
});

after(() => {
  cleanup();
  delete globalThis.__testSupabase;
});

test("R9 Settings shows a Password card with the shared rules", async () => {
  mockSupabase();
  const { container } = render(createElement(PasswordCard));
  await waitFor(() => assert.ok(screen.getByText("Change password")));
  assert.ok(screen.getByLabelText("New password"));
  assert.ok(screen.getByLabelText("Confirm password"));
  for (const label of ["At least 10 characters", "Not the same as your email", "Not only numbers", "Both passwords match"]) {
    assert.ok(container.textContent.includes(label), label);
  }
  assert.ok(screen.getByRole("button", { name: /Update password/ }));
  assertNoUndefinedErrors();
});

test("R9 a weak or mismatched password never calls updateUser", async () => {
  const calls = mockSupabase();
  const { container } = render(createElement(PasswordCard));
  await waitFor(() => assert.ok(screen.getByLabelText("New password")));

  fill(container, "short", "short");
  submit();
  await waitFor(() => assert.equal(screen.getByTestId("password-message").textContent, "Use at least 10 characters."));
  assert.equal(calls.updateUser.length, 0);

  fill(container, GOOD, `${GOOD}x`);
  submit();
  await waitFor(() => assert.equal(screen.getByTestId("password-message").textContent, "The passwords do not match."));
  assert.equal(calls.updateUser.length, 0);
  assertNoUndefinedErrors();
});

test("R9 a valid password is saved without a reload and the fields clear", async () => {
  const calls = mockSupabase();
  const { container } = render(createElement(PasswordCard));
  await waitFor(() => assert.ok(screen.getByLabelText("New password")));

  fill(container, GOOD, GOOD);
  submit();
  await waitFor(() => assert.equal(screen.getByTestId("password-message").textContent, "Password updated."));
  assert.deepEqual(calls.updateUser, [{ password: GOOD }]);
  assert.equal(container.querySelector("#settings-new-password").value, "");
  assert.equal(container.querySelector("#settings-confirm-password").value, "");
  assertNoUndefinedErrors();
});

test("R9 updateUser re-authentication errors ask the user to sign in again", async () => {
  const calls = mockSupabase({ error: { status: 403, message: "Reauthentication required" } });
  const { container } = render(createElement(PasswordCard));
  await waitFor(() => assert.ok(screen.getByLabelText("New password")));

  fill(container, GOOD, GOOD);
  submit();
  await waitFor(() =>
    assert.match(screen.getByTestId("password-message").textContent, /sign in again and retry/i),
  );
  assert.equal(calls.updateUser.length, 1);
  assertNoUndefinedErrors();
});
