/**
 * Run the REAL items-route decoration against REAL production rows.
 *
 * This is the data half of B4: it calls the same helpers the route calls
 * (listItems → withCoverUrls → presignGet) with the production service-role
 * client, so the response shape the page receives is checked against the seven
 * real items. Read-only: one SELECT and N presigns, no write of any kind.
 *
 *   node scripts/trends_items_contract.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { register } from "node:module";

register("../tests/support/jsxLoader.mjs", import.meta.url);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND = path.resolve(HERE, "..");

function loadEnvLocal() {
  const file = path.join(FRONTEND, ".env.local");
  const env = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line || line.trim().startsWith("#")) continue;
    const index = line.indexOf("=");
    if (index < 1) continue;
    env[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  }
  return env;
}

const env = { ...loadEnvLocal(), ...process.env };
// The route reads these through process.env; the module-level S3 client reads them
// once, so they must be present before the imports below resolve.
for (const name of [
  "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY",
  "S3_ENDPOINT_URL", "S3_ENDPOINT_URL_S3", "S3_REGION",
]) {
  if (env[name]) process.env[name] = env[name];
}
process.env.SUPABASE_URL = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
process.env.SUPABASE_SERVICE_ROLE_KEY = env.SUPABASE_SERVICE_ROLE_KEY;

const { getServerSupabase } = await import("@/lib/supabaseServer");
const { listItems } = await import("@/lib/trends/items.js");
const { withCoverUrls } = await import("@/lib/trends/covers.js");
const { presignGet } = await import("@/lib/s3Server");

const supabase = getServerSupabase();
const rows = await listItems(supabase, { limit: 200 });
const items = await withCoverUrls(rows, { presign: (key, ttl) => presignGet(key, ttl) });

const report = {
  rows: rows.length,
  returned: items.length,
  withCoverUrl: items.filter((item) => Boolean(item.cover_url)).length,
  nullCoverUrl: items.filter((item) => !item.cover_url).length,
  leakedCoverKey: items.filter((item) => "cover_key" in item).length,
  leakedVideoKey: items.filter((item) => "video_key" in item).length,
  leakedBucketField: items.filter((item) => "bucket" in item || "s3_bucket" in item).length,
  // A presigned URL carries the bucket in its host by construction — that is the
  // approved mechanism, not a leak. What must never appear is a bucket or key as a
  // DATA field the client could re-use.
  bucketInSignedUrlOnly: items.filter((item) => JSON.stringify(
    Object.fromEntries(Object.entries(item).filter(([key]) => key !== "cover_url")),
  ).includes(env.S3_BUCKET)).length,
  sample: items.slice(0, 3).map((item) => ({
    video_id: item.video_id,
    status: item.status,
    video_status: item.video_status,
    outlier: item.outlier,
    reach_label: item.outlier ? Math.round(Number(item.outlier) * 10) / 10 : null,
    cover_url_kind: item.cover_url ? "presigned https" : "null",
    cover_url_has_signature: item.cover_url ? item.cover_url.includes("X-Amz-Signature") : false,
  })),
};

console.log(JSON.stringify(report, null, 2));
