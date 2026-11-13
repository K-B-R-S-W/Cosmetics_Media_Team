import { NextResponse } from "next/server";
import crypto from "crypto";
import { createUploadTarget } from "../../../../lib/s3Server.js";

export const dynamic = "force-dynamic";

export async function POST(request) {
  const requestId = crypto.randomUUID();
  try {
    const body = await request.json();
    const { status, body: payload } = await createUploadTarget(body);
    return NextResponse.json(payload, { status });
  } catch (err) {
    console.error(`[analyze/upload-url] request failed (request ${requestId}):`, err);
    return NextResponse.json({ error: "Internal server error", requestId }, { status: 500 });
  }
}

