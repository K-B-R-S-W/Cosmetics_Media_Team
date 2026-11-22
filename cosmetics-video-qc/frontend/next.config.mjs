/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // src/lib/whatIfEngine.js imports ../../../shared/forecast_limits.json, which is
  // one level above this package. Turbopack only resolves inside its root, so the
  // root is widened to the repo folder instead of duplicating the shared file.
  turbopack: {
    root: import.meta.dirname + "/..",
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "**.supabase.co" },
      { protocol: "https", hostname: "images.unsplash.com" },
    ],
  },
};

export default nextConfig;
