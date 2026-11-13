import { NextResponse } from "next/server";
import { createHealthCache } from "@/lib/healthCache";
import { loadHealth, publicHealthBody } from "@/lib/healthService";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

const healthCache = createHealthCache(2000);

/**
 * Public uptime contract. The sidebar and dashboard use /api/health/detail
 * (session required); worker diagnostics stay out of the anonymous body.
 */
export async function GET() {
  const result = await healthCache.get(loadHealth);
  return NextResponse.json(publicHealthBody(result.body), {
    status: result.statusCode,
    headers: {
      "Cache-Control": "public, max-age=0, s-maxage=2, stale-while-revalidate=3",
    },
  });
}
