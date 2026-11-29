/**
 * P4.1 hotfix guards — the JSX loader the render smoke tests register.
 *
 * `node --test` cannot parse JSX, so this module-customisation hook transforms every
 * file under `frontend/src` with esbuild (JSX automatic runtime) and resolves the
 * `@/` alias from jsconfig.json. Next's own modules are replaced by tiny stand-ins
 * because there is no app-router runtime in a unit test, and the browser Supabase
 * client is replaced by a hook so a test can hand the sidebar a real session.
 *
 * It never changes what the shipped app does: only test processes register it.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { transformSync } from "esbuild";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const SRC = path.join(ROOT, "src");
// Stubs live on a real file URL so their bare imports ("react") still resolve from
// this package's node_modules; the directory never exists on disk.
const STUB_DIR = path.join(HERE, ".virtual-stubs");
const STUB_URLS = new Map();

const STUBS = new Map([
  [
    "child_process",
    `import { execFile as realExecFile, spawn, exec } from "node:child_process";
export { spawn, exec };
export function execFile(...args) {
  return (globalThis.__testExecFile || realExecFile)(...args);
}`,
  ],
  [
    "next/link",
    `import React from "react";
export default function Link({ href, children, replace, scroll, prefetch, shallow, passHref, legacyBehavior, ...rest }) {
  const url = typeof href === "string" ? href : (href && (href.pathname || href.href)) || "#";
  return React.createElement("a", { href: url, ...rest }, children);
}`,
  ],
  [
    "next/image",
    `import React from "react";
export default function Image({ src, alt, width, height, priority, fill, loader, quality, placeholder, blurDataURL, unoptimized, sizes, style, ...rest }) {
  const url = typeof src === "string" ? src : (src && src.src) || "";
  return React.createElement("img", { src: url, alt: alt || "", width, height, style, ...rest });
}`,
  ],
  [
    "next/navigation",
    `export function usePathname() { return globalThis.__testPathname || "/"; }
export function useRouter() {
  return globalThis.__testRouter || { push() {}, replace() {}, refresh() {}, back() {}, prefetch() {} };
}
export function useParams() { return globalThis.__testParams || {}; }
export function useSearchParams() { return new URLSearchParams(); }
export function redirect() {}
export function notFound() { throw new Error("NEXT_NOT_FOUND"); }`,
  ],
  [
    "next/server",
    `function jsonResponse(body, init = {}) {
  const headers = new Headers(init.headers || {});
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), { status: init.status ?? 200, headers });
}
export class NextRequest extends Request {}
export class NextResponse extends Response {
  static json(body, init) { return jsonResponse(body, init); }
  static redirect(url, status = 307) { return new Response(null, { status, headers: { location: String(url) } }); }
  static next(init = {}) { return new Response(null, { status: 200, ...init }); }
}
NextResponse.json = (body, init) => jsonResponse(body, init);
// Tests run a route handler directly, so there is no response lifecycle for
// after() to hook into. Record the callbacks so a test can run them explicitly
// instead of letting them fire unpredictably after the assertion.
export function after(callback) {
  (globalThis.__testAfterCallbacks ||= []).push(callback);
  return undefined;
}`,
  ],
  [
    "@/lib/supabaseBrowser",
    `export function getBrowserSupabase() { return globalThis.__testSupabase || null; }
export function createBrowserSupabase() { return getBrowserSupabase(); }
export default { getBrowserSupabase, createBrowserSupabase };`,
  ],
  [
    "@/lib/supabaseAuthServer",
    `export async function getCurrentUser() { return globalThis.__testCurrentUser || null; }
export function getAuthSupabase() { return globalThis.__testAuthSupabase || null; }`,
  ],
  ["css-module", "export default {};"],
]);

const CSS_STUB = "css-module";

function isFile(candidate) {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/** Resolve an extensionless import the way Next's bundler does. */
function resolveFile(base) {
  const candidates = [
    base,
    `${base}.js`,
    `${base}.jsx`,
    `${base}.mjs`,
    path.join(base, "index.js"),
    path.join(base, "index.jsx"),
  ];
  return candidates.find(isFile) || null;
}

export async function resolve(specifier, context, nextResolve) {
  if (STUBS.has(specifier)) {
    const url = pathToFileURL(
      path.join(STUB_DIR, `${specifier.replace(/[^\w.-]+/g, "_")}.mjs`),
    ).href;
    STUB_URLS.set(url, specifier);
    return { url, shortCircuit: true, format: "module" };
  }
  if (specifier.endsWith(".css")) {
    const url = pathToFileURL(path.join(STUB_DIR, "css_module.mjs")).href;
    STUB_URLS.set(url, CSS_STUB);
    return { url, shortCircuit: true, format: "module" };
  }
  // Only JS/JSX targets are re-declared as modules. A resolved .json import must
  // keep Node's own "json" format, or `with { type: "json" }` is rejected.
  const moduleResult = (target) => ({
    url: pathToFileURL(target).href,
    shortCircuit: true,
    ...(/\.json$/.test(target) ? {} : { format: "module" }),
  });
  if (specifier.startsWith("@/")) {
    const target = resolveFile(path.join(SRC, specifier.slice(2)));
    if (target) return moduleResult(target);
  }
  const parent = context.parentURL;
  if (specifier.startsWith(".") && parent && parent.startsWith("file:")) {
    const parentPath = fileURLToPath(parent);
    if (parentPath.startsWith(SRC)) {
      const target = resolveFile(path.resolve(path.dirname(parentPath), specifier));
      if (target) return moduleResult(target);
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (STUB_URLS.has(url)) {
    return { format: "module", shortCircuit: true, source: STUBS.get(STUB_URLS.get(url)) };
  }
  if (url.startsWith("file:")) {
    const filePath = fileURLToPath(url);
    if (/\.(jsx?|mjs)$/.test(filePath) && filePath.startsWith(SRC)) {
      const source = fs.readFileSync(filePath, "utf8");
      const { code } = transformSync(source, {
        loader: "jsx",
        jsx: "automatic",
        format: "esm",
        target: "node20",
        // Keep `with { type: "json" }` on JSON imports. Without this, esbuild
        // prints "with { type: 'json' }" for the shipped app but Node then treats
        // shared/forecast_limits.json as JavaScript and fails to parse it.
        supported: { "import-attributes": true },
        sourcefile: filePath,
      });
      return { format: "module", shortCircuit: true, source: code };
    }
  }
  return nextLoad(url, context);
}
