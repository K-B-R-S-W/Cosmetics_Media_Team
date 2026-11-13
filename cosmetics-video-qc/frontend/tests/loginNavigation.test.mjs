import test, { after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";

import { setupDom, clearConsoleErrors } from "./support/dom.mjs";

setupDom();
const { render, screen, fireEvent, cleanup, act } = await import("@testing-library/react");
const LoginPage = (await import("../src/app/login/page.jsx")).default;
const {
  LOGIN_NAVIGATION_TIMEOUT_MESSAGE,
  LOGIN_NAVIGATION_TIMEOUT_MS,
} = await import("../src/lib/loginNavigation.js");

let replaceCalls = [];

beforeEach(() => {
  cleanup();
  clearConsoleErrors();
  replaceCalls = [];
  globalThis.__testSupabase = {
    auth: {
      signInWithPassword: async () => ({ error: null }),
    },
  };
  globalThis.__testRouter = {
    replace: (...args) => replaceCalls.push(args),
    refresh() {},
  };
});

after(() => cleanup());

test("a successful submit re-enables the button after 15 seconds if the page has not navigated", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    render(createElement(LoginPage));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "editor@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });

    const button = screen.getByTestId("login-submit");
    fireEvent.click(button);
    await act(async () => { await Promise.resolve(); });

    assert.equal(replaceCalls.length, 1, "the successful path still asks the router to navigate");
    assert.equal(button.disabled, true);
    assert.equal(button.getAttribute("aria-busy"), "true");
    assert.equal(screen.queryByRole("alert"), null);

    act(() => { mock.timers.tick(LOGIN_NAVIGATION_TIMEOUT_MS - 1); });
    assert.equal(button.disabled, true, "nothing changes before 15 seconds");

    act(() => { mock.timers.tick(1); });
    assert.equal(button.disabled, false);
    assert.equal(button.getAttribute("aria-busy"), "false");
    assert.equal(screen.getByRole("alert").textContent, LOGIN_NAVIGATION_TIMEOUT_MESSAGE);
    assert.match(LOGIN_NAVIGATION_TIMEOUT_MESSAGE, /15 seconds/);
    assert.match(LOGIN_NAVIGATION_TIMEOUT_MESSAGE, /retry/i);
  } finally {
    mock.timers.reset();
  }
});

test("a failed sign-in clears the timer and keeps the real error", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  globalThis.__testSupabase = {
    auth: {
      signInWithPassword: async () => ({
        error: { name: "AuthApiError", status: 400, message: "Invalid login credentials" },
      }),
    },
  };
  try {
    render(createElement(LoginPage));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "editor@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByTestId("login-submit"));
    await act(async () => { await Promise.resolve(); });

    assert.equal(replaceCalls.length, 0);
    assert.equal(screen.getByTestId("login-submit").disabled, false);
    assert.equal(screen.getByRole("alert").textContent, "Invalid email or password");

    act(() => { mock.timers.tick(LOGIN_NAVIGATION_TIMEOUT_MS); });
    assert.equal(screen.getByRole("alert").textContent, "Invalid email or password");
  } finally {
    mock.timers.reset();
  }
});
