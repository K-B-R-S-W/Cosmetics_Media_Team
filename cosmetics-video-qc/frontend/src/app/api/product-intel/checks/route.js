import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { CheckRequestError, enqueueCheck } from "@/lib/productIntel/checks.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function POST(request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const body = await request.json().catch(() => ({}));
    const result = await enqueueCheck({
      supabase: getServerSupabase(),
      userId: user.id,
      productId: body.productId,
      url: body.url,
    });
    return NextResponse.json(result, { status: result.created ? 201 : 200 });
  } catch (error) {
    if (error instanceof CheckRequestError) {
      return NextResponse.json({ error: error.userMessage }, { status: error.status });
    }
    return internalError(error, { route: "product-intel/checks" });
  }
}
