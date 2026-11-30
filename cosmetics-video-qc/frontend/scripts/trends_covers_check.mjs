/**
 * Read-only production check for the covers fix (B1/B4, data half).
 *
 * It does two things and nothing else:
 *   1. SELECT video_id, cover_key, status, video_status from trend_items;
 *   2. presign each key exactly as GET /api/trends/items does, then HEAD the result.
 *
 * No insert, no update, no delete, no S3 write. Secrets are read from
 * frontend/.env.local and never printed.
 *
 *   node scripts/trends_covers_check.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { S3Client, HeadObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND = path.resolve(HERE, "..");

function loadEnvLocal() {
  const file = path.join(FRONTEND, ".env.local");
  if (!fs.existsSync(file)) throw new Error("frontend/.env.local is missing");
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
const URL_ = env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL;
const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
if (!URL_ || !KEY) throw new Error("Supabase URL / service role key missing");

const s3 = new S3Client({
  endpoint: env.S3_ENDPOINT_URL || env.S3_ENDPOINT_URL_S3,
  region: env.S3_REGION || "auto",
  forcePathStyle: true,
  credentials: {
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
  },
});

const response = await fetch(
  `${URL_.replace(/\/$/, "")}/rest/v1/trend_items?select=video_id,cover_key,status,video_status,expires_at&order=last_seen_at.desc&limit=50`,
  { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } },
);
if (!response.ok) {
  throw new Error(`Supabase read failed: ${response.status} ${await response.text()}`);
}
const rows = await response.json();

const report = { total: rows.length, withCoverKey: 0, presignOk: 0, objectExists: 0, failures: [], items: [] };

for (const row of rows) {
  const entry = {
    video_id: row.video_id,
    status: row.status,
    video_status: row.video_status,
    has_cover_key: Boolean(row.cover_key),
    presigned: false,
    exists: false,
  };
  if (row.cover_key) {
    report.withCoverKey += 1;
    try {
      const url = await getSignedUrl(
        s3,
        new GetObjectCommand({ Bucket: env.S3_BUCKET, Key: row.cover_key }),
        { expiresIn: 3600 },
      );
      // The URL is deliberately not printed: only its shape and validity matter here.
      entry.presigned = /^https?:\/\//.test(url) && url.includes("X-Amz-Signature");
      if (entry.presigned) report.presignOk += 1;
      await s3.send(new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: row.cover_key }));
      entry.exists = true;
      report.objectExists += 1;
    } catch (error) {
      report.failures.push({ video_id: row.video_id, error: error.name || "error" });
    }
  }
  if (row.expires_at) entry.expires_at = row.expires_at;
  report.items.push(entry);
}

console.log(JSON.stringify(report, null, 2));
