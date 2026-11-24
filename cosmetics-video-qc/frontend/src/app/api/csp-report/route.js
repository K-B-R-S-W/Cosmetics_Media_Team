import { NextResponse } from "next/server";

/**
 * RUN 15 / F2-07: the receiver for the report-only CSP.
 *
 * The policy shipped in `next.config.mjs` is deliberately Report-Only, but a
 * Report-Only policy with no `report-uri`/`report-to` collects nothing: the browser
 * discards every violation, so "flip it to enforcing once the report is clean" had no
 * report to read.
 *
 * WHAT THIS DOES: one structured console line per report (blocked-uri, violated
 * directive, document-uri) and a 204. Nothing is stored, nothing is echoed, no
 * third-party service is involved.
 *
 * AUTH: browsers POST CSP reports without cookies, so this route is on the
 * middleware's exact-path public list, like `/api/health`. It exposes no data and
 * accepts no instruction - it only writes a log line - so an anonymous caller gains
 * nothing beyond filling a log. The body is capped (10 KB) and the method is POST-only.
 *
 * PII: document-uri can contain a path. It is logged, never rendered back to a caller.
 */

export const dynamic = "force-dynamic";

const MAX_BYTES = 10 * 1024;

export async function POST(request) {
  // Reject on the declared length before reading a byte where the client sends one.
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BYTES) {
    return new NextResponse(null, { status: 413 });
  }

  let raw = "";
  try {
    raw = await request.text();
  } catch (_) {
    return new NextResponse(null, { status: 400 });
  }
  // A chunked body has no content-length; enforce the same cap after reading.
  if (raw.length > MAX_BYTES) {
    return new NextResponse(null, { status: 413 });
  }

  let report = null;
  try {
    const parsed = JSON.parse(raw);
    report = parsed && typeof parsed === "object" ? (parsed["csp-report"] || parsed) : null;
  } catch (_) {
    report = null;
  }
  if (!report || typeof report !== "object") {
    return new NextResponse(null, { status: 400 });
  }

  const text = (value, limit) => (typeof value === "string" ? value.slice(0, limit) : null);
  console.warn("[csp-report]", JSON.stringify({
    blockedUri: text(report["blocked-uri"], 300),
    violatedDirective: text(report["violated-directive"] || report["effective-directive"], 120),
    documentUri: text(report["document-uri"], 300),
    disposition: text(report.disposition, 40),
  }));

  return new NextResponse(null, { status: 204 });
}
