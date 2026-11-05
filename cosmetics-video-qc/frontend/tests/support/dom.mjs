/**
 * P4.1 hotfix guards — the DOM + fetch harness for the render smoke tests.
 *
 * `setupDom()` registers the JSX loader (tests/support/jsxLoader.mjs) and installs a
 * jsdom window as the global environment, so a test file must call it BEFORE importing
 * any component with a dynamic `await import(...)`.
 */
import { register } from "node:module";
import { JSDOM } from "jsdom";

const CONSOLE_ERRORS = [];

const WINDOW_GLOBALS = [
  "HTMLElement", "HTMLInputElement", "HTMLButtonElement", "HTMLAnchorElement",
  "HTMLFormElement", "HTMLSelectElement", "HTMLTextAreaElement", "HTMLDivElement",
  "HTMLSpanElement", "HTMLImageElement", "HTMLParagraphElement", "HTMLTableElement",
  "Element", "Node", "NodeList", "DocumentFragment", "Text", "Comment", "Document",
  "Event", "MouseEvent", "KeyboardEvent", "CustomEvent", "FocusEvent", "InputEvent",
  "PointerEvent", "MutationObserver", "SVGElement", "XMLSerializer", "DOMParser",
  "NodeFilter", "DOMRect", "history", "location", "localStorage", "sessionStorage",
  "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle", "innerWidth",
  "innerHeight", "CSS",
];

function define(key, value) {
  Object.defineProperty(globalThis, key, {
    value,
    writable: true,
    configurable: true,
    enumerable: true,
  });
}

export function setupDom() {
  register("./jsxLoader.mjs", import.meta.url);

  const dom = new JSDOM("<!doctype html><html><body><div id=\"root\"></div></body></html>", {
    url: "http://localhost:3000/",
    pretendToBeVisual: true,
  });
  const { window } = dom;

  define("window", window);
  define("document", window.document);
  define("navigator", window.navigator);
  define("self", window);
  for (const key of WINDOW_GLOBALS) {
    if (!(key in window)) continue;
    const value = window[key];
    define(key, typeof value === "function" && !/^[A-Z]/.test(key) ? value.bind(window) : value);
  }

  if (!window.matchMedia) {
    window.matchMedia = (query) => ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    });
  }
  window.scrollTo = () => {};
  window.HTMLElement.prototype.scrollIntoView = () => {};
  if (!globalThis.ResizeObserver) {
    define("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
  }
  if (!globalThis.IntersectionObserver) {
    define("IntersectionObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() { return []; }
    });
  }
  if (typeof URL.createObjectURL !== "function") {
    URL.createObjectURL = () => "blob:test";
    URL.revokeObjectURL = () => {};
  }

  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  // A console.error is a failure signal: collect them so a test can assert none
  // mentioned an undefined value (and so the count is never silently swallowed).
  const originalError = console.error;
  console.error = (...args) => {
    CONSOLE_ERRORS.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(" "));
    originalError.apply(console, args);
  };
  globalThis.__consoleErrorRestore = () => {
    console.error = originalError;
  };

  return window;
}

/** Every console.error message logged since the process started. */
export function consoleErrors() {
  return [...CONSOLE_ERRORS];
}

export function clearConsoleErrors() {
  CONSOLE_ERRORS.length = 0;
}

/**
 * Fail when a render threw a ReferenceError-like message or logged one: the exact class
 * of bug that shipped the `checkCooldownMinutes` crash.
 */
export function assertNoUndefinedErrors() {
  const offenders = CONSOLE_ERRORS.filter((message) =>
    /is not defined|not defined|undefined is not|Cannot read (properties|property) of (undefined|null)/i.test(message),
  );
  if (offenders.length) {
    throw new Error(`console.error reported an undefined value:\n${offenders.join("\n")}`);
  }
}

/**
 * Install a fetch stub. ``routes`` is a list of ``[matcher, response]`` where matcher is
 * a string (substring) or RegExp and response is an object ``{status?, json}`` or a
 * function receiving ``{url, init}``.
 */
export function installFetchMock(routes) {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push({ url, method: init.method || "GET", body: init.body });
    const match = routes.find(([matcher]) =>
      matcher instanceof RegExp ? matcher.test(url) : url.includes(matcher),
    );
    if (!match) throw new Error(`Unexpected fetch in a render test: ${url}`);
    const payload = typeof match[1] === "function" ? match[1]({ url, init }) : match[1];
    const status = payload.status ?? 200;
    const body = payload.json;
    return {
      ok: status < 400,
      status,
      json: async () => body,
      text: async () => JSON.stringify(body),
      blob: async () => new Blob([]),
      headers: new Map(),
    };
  };
  return calls;
}
