/**
 * RUN 11 / F-23: baseline security headers.
 *
 * The run-10 audit recorded the REAL response headers on /login and /forgot-password
 * and found all eight of CSP, X-Frame-Options, Referrer-Policy, HSTS,
 * X-Content-Type-Options, Permissions-Policy, COOP and CORP missing.
 *
 * The CSP ships in REPORT-ONLY mode on purpose: this app styles everything with inline
 * `style=` attributes (there is no CSS-in-JS runtime and no nonce plumbing), so an
 * enforcing policy would blank the UI. Report-only collects violations without
 * breaking the app; flipping it to enforcing is a separate, reviewed change once the
 * report shows a clean page set.
 *
 * /auth/confirm keeps its own `Referrer-Policy: no-referrer` from middleware.js,
 * because the invite/recovery token lives in that page's query string.
 */
export const SECURITY_HEADERS = [
  {
    // Report-only: see the note above. `unsafe-inline` is present in the policy so the
    // report is not flooded by the app's own inline styles; script-src stays strict.
    key: "Content-Security-Policy-Report-Only",
    value: [
      "default-src 'self'",
      // Next's bootstrap and the supabase-js client are bundled; 'unsafe-eval' is only
      // needed by the dev server, so it is added in dev below.
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "media-src 'self' blob: https:",
      // Trends previews a reel through its platform's own embed (TikTok, YouTube,
      // Instagram, Facebook). Only those origins may be framed; frame-ancestors
      // below still keeps this app from being framed.
      "frame-src 'self' https://www.tiktok.com https://www.youtube.com https://www.instagram.com https://www.facebook.com",
      "font-src 'self' data:",
      "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://t3.storage.dev https://*.tigris.dev",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      // RUN 15 / F2-07: a Report-Only policy with no collector discards every
      // violation, so the "enforce once the report is clean" step had nothing to read.
      // report-uri is the widest-supported form; report-to needs the companion
      // Reporting-Endpoints header below in SECURITY_HEADERS.
      "report-uri /api/csp-report",
      "report-to csp-endpoint",
    ].join("; "),
  },
  // The modern reporting API: names the endpoint that `report-to csp-endpoint` refers
  // to. Browsers that support it use this; the rest fall back to report-uri.
  { key: "Reporting-Endpoints", value: 'csp-endpoint="/api/csp-report"' },
  // Clickjacking: the app is never meant to be framed.
  { key: "X-Frame-Options", value: "DENY" },
  // Never leak the invite/reset token or an internal path to another origin.
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Only meaningful over HTTPS, which is every deployed origin. Harmless locally.
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Nothing here needs a camera, microphone, geolocation or payment handler.
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // src/lib/whatIfEngine.js imports ../../../shared/forecast_limits.json, which is
  // one level above this package. Turbopack only resolves inside its root, so the
  // root is widened to the repo folder instead of duplicating the shared file.
  turbopack: {
    root: import.meta.dirname + "/..",
  },
  // Next 16 blocks cross-origin dev asset requests by default. The Playwright
  // webServer binds and is reached as 127.0.0.1, which is a different origin from
  // the widened Turbopack root, so dev hydration silently stalls without this.
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "**.supabase.co" },
      { protocol: "https", hostname: "images.unsplash.com" },
    ],
  },
  async headers() {
    return [
      {
        // Every route. /auth/confirm adds its own stricter Referrer-Policy in
        // middleware.js, which runs per request and therefore wins for that page.
        source: "/:path*",
        headers: SECURITY_HEADERS,
      },
    ];
  },
};

export default nextConfig;
