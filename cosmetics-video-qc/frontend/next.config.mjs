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
};

export default nextConfig;
