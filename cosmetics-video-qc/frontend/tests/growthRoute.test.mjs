import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
const S3_ENV = {
  S3_ENDPOINT_URL: "https://s3.test",
  S3_BUCKET: "test-bucket",
  S3_REGION: "auto",
  S3_ACCESS_KEY_ID: "test-access",
  S3_SECRET_ACCESS_KEY: "test-secret",
};
Object.assign(process.env, S3_ENV);

const { GET } = await import("../src/app/api/dashboard/growth/route.js");
const { resetS3Client } = await import("../src/lib/s3Server.js");

const CACHE_KEY = "competitor-posts/previews/janet-abc123.jpg";
const LIVE = "https://scontent.xx.fbcdn.net/v/t39/cover.jpg?oe=EXPIRES";

function snapshotRow(overrides = {}) {
  return {
    post_id: "post-1",
    platform: "tiktok",
    competitor_name: "Janet",
    captured_at: "2026-10-01T00:00:00Z",
    views: 100,
    likes: 10,
    comments: 1,
    shares: 0,
    saves: null,
    competitor_posts: {
      thumbnail_url: LIVE,
      preview_cache_key: CACHE_KEY,
      post_url: "https://www.tiktok.com/@janet/video/1",
      caption: "Night routine",
    },
    ...overrides,
  };
}

function installSupabase(rows) {
  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.includes("/rest/v1/post_metric_snapshots")) {
      return new Response(JSON.stringify(rows), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}

async function growthBody(rows = [
  snapshotRow(),
  snapshotRow({ captured_at: "2026-10-02T00:00:00Z", likes: 110 }),
]) {
  installSupabase(rows);
  const response = await GET(new Request("http://localhost/api/dashboard/growth?metric=likes"));
  assert.equal(response.status, 200);
  return response.json();
}

beforeEach(() => {
  Object.assign(process.env, S3_ENV);
  resetS3Client();
});

test("P-IMG the presigned cached poster wins over the expiring live URL", async () => {
  const body = await growthBody();
  const mover = body.windows["7"][0];
  assert.match(mover.cachedThumbnailUrl, /^https:\/\/s3\.test\/test-bucket\/competitor-posts\/previews\//);
  assert.match(mover.cachedThumbnailUrl, /janet-abc123\.jpg/);
  assert.equal(mover.liveThumbnailUrl, LIVE);
  assert.equal(mover.thumbnailUrl, mover.cachedThumbnailUrl);
});

test("P-IMG without a cache key the live URL is returned (and no presign is attempted)", async () => {
  const body = await growthBody([
    snapshotRow({
      competitor_posts: {
        thumbnail_url: LIVE,
        preview_cache_key: null,
        post_url: "https://www.tiktok.com/@janet/video/1",
        caption: "Night routine",
      },
    }),
    snapshotRow({
      captured_at: "2026-10-02T00:00:00Z",
      likes: 110,
      competitor_posts: {
        thumbnail_url: LIVE,
        preview_cache_key: null,
        post_url: "https://www.tiktok.com/@janet/video/1",
        caption: "Night routine",
      },
    }),
  ]);
  const mover = body.windows["7"][0];
  assert.equal(mover.cachedThumbnailUrl, null);
  assert.equal(mover.liveThumbnailUrl, LIVE);
  assert.equal(mover.thumbnailUrl, LIVE);
});

test("P-IMG a presign failure falls back to the live URL instead of failing the route", async () => {
  process.env.S3_ENDPOINT_URL = "not a url";
  resetS3Client();
  try {
    const body = await growthBody();
    const mover = body.windows["7"][0];
    assert.equal(mover.cachedThumbnailUrl, null);
    assert.equal(mover.liveThumbnailUrl, LIVE);
    assert.equal(mover.thumbnailUrl, LIVE);
  } finally {
    process.env.S3_ENDPOINT_URL = S3_ENV.S3_ENDPOINT_URL;
    resetS3Client();
  }
});
