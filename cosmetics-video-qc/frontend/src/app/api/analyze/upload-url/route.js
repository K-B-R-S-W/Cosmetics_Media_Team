import { NextResponse } from "next/server";
import { createUploadTarget } from "../../../../lib/s3Server.js";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const body = await request.json();
    const { status, body: payload } = await createUploadTarget(body);
    return NextResponse.json(payload, { status });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

