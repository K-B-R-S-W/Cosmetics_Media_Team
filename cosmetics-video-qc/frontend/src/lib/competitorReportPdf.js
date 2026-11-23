/**
 * RUN 11 / F-09: can this deployment render a competitor-report PDF?
 *
 * The renderer shells out to `python -m export.competitor_report_pdf`, so it needs the
 * backend host (and its fonts). On Vercel there is no Python, so the route answers 503
 * by design — which meant the UI offered a button that could never work.
 *
 * One predicate so the capability flag, the route's 503 and the UI's disabled state
 * cannot drift. Building worker-side rendering is deliberately out of scope for this
 * run; see the audit report for the design.
 */
export const COMPETITOR_PDF_UNAVAILABLE_TEXT =
  "PDF export for competitor reports is not available in the hosted app yet";

export function competitorReportPdfAvailable(env = process.env) {
  return !env.VERCEL;
}
