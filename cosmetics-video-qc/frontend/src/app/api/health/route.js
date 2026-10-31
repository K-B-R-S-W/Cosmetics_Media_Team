import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { buildHealthResponse } from "@/lib/healthContract";
import { createHealthCache } from "@/lib/healthCache";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

const healthCache = createHealthCache(2000);

function json(result) {
  return NextResponse.json(result.body, {
    status: result.statusCode,
    headers: {
      "Cache-Control": "public, max-age=0, s-maxage=2, stale-while-revalidate=3",
    },
  });
}

async function loadHealth() {
  try {
    const { data, error } = await getServerSupabase()
      .from("settings")
      .select("key, value, updated_at")
      .in("key", ["__system_worker_heartbeat", "__system_deploy_paused"]);
    if (error) return buildHealthResponse({ databaseOk: false });
    const rows = data || [];
    return buildHealthResponse({
      databaseOk: true,
      heartbeatRow: rows.find((row) => row.key === "__system_worker_heartbeat"),
      pauseValue: rows.find((row) => row.key === "__system_deploy_paused")?.value,
    });
  } catch {
    return buildHealthResponse({ databaseOk: false });
  }
}

export async function GET() {
  return json(await healthCache.get(loadHealth));
}
