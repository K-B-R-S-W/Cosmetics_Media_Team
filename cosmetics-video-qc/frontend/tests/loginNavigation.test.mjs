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
  loginTargetPath,
  loginTargetFromSearch,
  navigateHard,
} = await import("../src/lib/loginNavigation.js");

let assignedUrls = [];

beforeEach(() => {
  cleanup();
  clearConsoleErrors();
  assignedUrls = [];
  Object.defineProperty(globalThis, "location", {
    value: { assign: (url) => assignedUrls.push(url) },
    writable: true,
    configurable: true,
  });
  globalThis.__testSupabase = {
    auth: {
      signInWithPassword: async () => ({ error: null }),
    },
  };
});

after(() => cleanup());

test("a successful submit starts a hard navigation to the safe next path", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    render(createElement(LoginPage));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "editor@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });

    const button = screen.getByTestId("login-submit");
    fireEvent.click(button);
    await act(async () => { await Promise.resolve(); });

    assert.deepEqual(assignedUrls, ["/"], "the successful path leaves the document");
    assert.equal(button.disabled, true);
    assert.equal(button.getAttribute("aria-busy"), "true");
    assert.equal(screen.queryByRole("alert"), null);

    act(() => { mock.timers.tick(LOGIN_NAVIGATION_TIMEOUT_MS - 1); });
    assert.equal(button.disabled, true, "nothing changes before 15 seconds");

    act(() => { mock.timers.tick(1); });
    assert.equal(button.disabled, false);
    assert.equal(button.getAttribute("aria-busy"), "false");
    assert.equal(screen.getByRole("alert").textContent, LOGIN_NAVIGATION_TIMEOUT_MESSAGE);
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

    assert.deepEqual(assignedUrls, []);
    assert.equal(screen.getByTestId("login-submit").disabled, false);
    assert.equal(screen.getByRole("alert").textContent, "Invalid email or password");

    act(() => { mock.timers.tick(LOGIN_NAVIGATION_TIMEOUT_MS); });
    assert.equal(screen.getByRole("alert").textContent, "Invalid email or password");
  } finally {
    mock.timers.reset();
  }
});

test("loginTargetPath keeps same-origin paths and rejects everything else", () => {
  assert.equal(loginTargetPath("/competitors"), "/competitors");
  assert.equal(loginTargetPath("/competitors?tab=ads#top"), "/competitors?tab=ads#top");
  assert.equal(loginTargetPath(""), "/");
  assert.equal(loginTargetPath(null), "/");
  assert.equal(loginTargetPath("https://evil.example/login"), "/");
  assert.equal(loginTargetPath("//evil.example/login"), "/");
  assert.equal(loginTargetPath("/\\evil.example"), "/");
});

test("loginTargetFromSearch decodes next and keeps the fallback safe", () => {
  assert.equal(loginTargetFromSearch("next=%2Fanalyzer%3Ftab%3D1"), "/analyzer?tab=1");
  assert.equal(loginTargetFromSearch("?next=%2Fsettings"), "/settings");
  assert.equal(loginTargetFromSearch(""), "/");
  assert.equal(loginTargetFromSearch("next=%2F%2Fevil.example"), "/");
  assert.equal(loginTargetFromSearch("next=%2F%09%2Fevil.com"), "/");
  assert.equal(loginTargetFromSearch("next=%2F%0B%2Fx"), "/");
  assert.equal(loginTargetFromSearch("next=%2F%00%2Fx"), "/");
  assert.equal(loginTargetFromSearch("next=%2F%5Cevil.com"), "/");
  assert.equal(loginTargetFromSearch("next=%2F%2Fevil.com"), "/");
  assert.equal(loginTargetFromSearch("next=https%3A%2F%2Fevil.com"), "/");
  assert.equal(loginTargetFromSearch("next=%2F%2F%2Fevil.com"), "/");
  assert.equal(loginTargetFromSearch("next=%2Fcompetitors%3Fx%3D1%23a"), "/competitors?x=1#a");
});

test("navigateHard assigns the target and returns it", () => {
  const calls = [];
  const target = navigateHard("/login", { assign: (url) => calls.push(url) });
  assert.equal(target, "/login");
  assert.deepEqual(calls, ["/login"]);
  assert.equal(navigateHard("", { assign: (url) => calls.push(url) }), "/");
});

test("the backup message tells the user a reload is safe", () => {
  assert.match(LOGIN_NAVIGATION_TIMEOUT_MESSAGE, /15 seconds/);
  assert.match(LOGIN_NAVIGATION_TIMEOUT_MESSAGE, /reload/i);
  assert.match(LOGIN_NAVIGATION_TIMEOUT_MESSAGE, /safe/i);
  assert.match(LOGIN_NAVIGATION_TIMEOUT_MESSAGE, /Sign in again/i);
});
