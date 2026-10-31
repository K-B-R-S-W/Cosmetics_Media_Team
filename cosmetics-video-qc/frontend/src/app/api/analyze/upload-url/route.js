import { NextResponse } from "next/server";
import crypto from "crypto";
import { getServerSupabase } from "@/lib/supabaseServer";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const body = await request.json();
    const filename = body.filename || "video.mp4";
    const contentType = body.contentType || "video/mp4";

    const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
    const uniquePath = `uploads/${Date.now()}_${safeName}`;
    const videoId = crypto.randomUUID();
    const jobId = crypto.randomUUID();

    const supabase = getServerSupabase();
    const { data, error } = await supabase.storage
      .from("videos")
      .createSignedUploadUrl(uniquePath);

    if (error) {
      return NextResponse.json(
        { error: `Failed to create signed upload URL: ${error.message}` },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      signedUrl: data.signedUrl,
      token: data.token,
      path: uniquePath,
      videoId,
      jobId,
      filename,
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
