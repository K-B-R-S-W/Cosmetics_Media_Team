import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { createHealthCache } from "@/lib/healthCache";
import { loadHealth } from "@/lib/healthService";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

const healthCache = createHealthCache(2000);

/**
 * Signed-in diagnostics for the sidebar badge and dashboard. The middleware
 * already requires a session; the handler repeats the check so direct calls and
 * a future middleware change cannot expose the detail body anonymously.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json(
      { error: "Authentication required" },
      { status: 401, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  const result = await healthCache.get(loadHealth);
  return NextResponse.json(result.body, {
    status: result.statusCode,
    headers: { "Cache-Control": "private, no-store" },
  });
}
