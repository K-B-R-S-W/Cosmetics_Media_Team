/**
 * P4.1 hotfix guards — a thrown render error shows a calm panel, never a blank page.
 *
 * The three App Router boundaries (`app/error.jsx`, `app/competitors/error.jsx`,
 * `app/competitors/report/[id]/error.jsx`) all render the shared ErrorPanel; this test
 * throws a real render error through a React error boundary and asserts the panel.
 */
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Component, createElement } from "react";
import { setupDom, clearConsoleErrors, consoleErrors } from "./support/dom.mjs";

setupDom();
const { render, screen, fireEvent, cleanup } = await import("@testing-library/react");
const ErrorPanel = (await import("../src/app/components/ErrorPanel.jsx")).default;
const GlobalError = (await import("../src/app/error.jsx")).default;
const CompetitorsError = (await import("../src/app/competitors/error.jsx")).default;
const ReportError = (await import("../src/app/competitors/report/[id]/error.jsx")).default;

beforeEach(() => {
  cleanup();
  clearConsoleErrors();
});
after(() => cleanup());

/** The same contract Next's App Router gives an error boundary. */
class Boundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (this.state.error) return this.props.fallback(this.state.error);
    return this.props.children;
  }
}

function Boom() {
  throw new Error("kaboom while rendering");
}

test("a thrown render error shows the panel instead of a blank page", () => {
  render(
    createElement(Boundary, {
      fallback: (error) => createElement(GlobalError, { error, reset: () => {} }),
      children: createElement(Boom),
    }),
  );
  assert.ok(screen.getByRole("alert"));
  assert.ok(screen.getByText(/Something went wrong on this page/i));
  assert.ok(screen.getByRole("button", { name: /Retry/i }));
  assert.ok(screen.getByRole("link", { name: /Back to dashboard/i }));
  assert.notEqual(document.body.textContent.trim(), "");
  // The real error is logged, never silently swallowed.
  assert.ok(consoleErrors().some((message) => message.includes("kaboom while rendering")));
});

test("Retry calls the boundary reset and the dashboard link points home", () => {
  let resets = 0;
  render(
    createElement(ErrorPanel, {
      error: new Error("boom"),
      reset: () => { resets += 1; },
      scope: "a test page",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: /Retry/i }));
  assert.equal(resets, 1);
  assert.equal(screen.getByRole("link", { name: /Back to dashboard/i }).getAttribute("href"), "/");
  assert.ok(consoleErrors().some((message) => message.includes("[error-boundary] a test page failed")));
});

test("every App Router boundary renders the same panel", () => {
  const boundaries = [
    ["app/error.jsx", GlobalError],
    ["app/competitors/error.jsx", CompetitorsError],
    ["app/competitors/report/[id]/error.jsx", ReportError],
  ];
  for (const [name, BoundaryComponent] of boundaries) {
    cleanup();
    render(createElement(BoundaryComponent, { error: new Error(`boom in ${name}`), reset: () => {} }));
    assert.ok(screen.getByText(/Something went wrong on this page/i), `${name} did not render the panel`);
  }
});
