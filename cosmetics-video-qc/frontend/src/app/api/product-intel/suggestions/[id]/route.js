import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { SearchRequestError, decideSuggestion } from "@/lib/productIntel/search.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function POST(request, { params }) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { id } = await params;
    const body = await request.json().catch(() => ({}));
    const result = await decideSuggestion({
      supabase: getServerSupabase(),
      userId: user.id,
      suggestionId: id,
      decision: body.decision,
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof SearchRequestError) {
      return NextResponse.json({ error: error.userMessage }, { status: error.status });
    }
    return internalError(error, { route: "product-intel/suggestions/[id]" });
  }
}
