import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { createCategory, listCategories, updateCategory } from "@/lib/trends/items.js";
import { slugifyCategory, validateCategoryInput } from "@/lib/trends/categories.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/** The relevance categories (Settings editor and the Trends filter chips). */
export async function GET() {
  try {
    const categories = await listCategories(getServerSupabase());
    return NextResponse.json({ categories });
  } catch (error) {
    return internalError(error, { route: "trends/categories" });
  }
}

/** Add a category. Its slug comes from the name and is the stable key. */
export async function POST(request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const checked = validateCategoryInput({
      label: body.label,
      include: body.includeKeywords,
      exclude: body.excludeKeywords,
    });
    if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 });

    const slug = slugifyCategory(checked.label);
    if (!slug) return NextResponse.json({ error: "Use letters or numbers in the name" }, { status: 400 });

    const supabase = getServerSupabase();
    const existing = await listCategories(supabase);
    if (existing.some((cat) => cat.slug === slug)) {
      return NextResponse.json({ error: "That category already exists" }, { status: 409 });
    }
    const category = await createCategory(supabase, {
      slug,
      label: checked.label,
      include_keywords: checked.includeKeywords,
      exclude_keywords: checked.excludeKeywords,
      is_active: true,
      sort_order: (existing.reduce((max, cat) => Math.max(max, Number(cat.sort_order) || 0), 0)) + 10,
    });
    return NextResponse.json({ category }, { status: 201 });
  } catch (error) {
    return internalError(error, { route: "trends/categories" });
  }
}

/**
 * Edit a category or switch it off. There is no DELETE on purpose: switching off is
 * the reversible pause, and reels already tagged keep their category.
 */
export async function PATCH(request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const slug = String(body.slug || "").trim();
    if (!slug) return NextResponse.json({ error: "slug is required" }, { status: 400 });

    const patch = {};
    if (typeof body.isActive === "boolean") patch.is_active = body.isActive;
    if (body.label !== undefined || body.includeKeywords !== undefined || body.excludeKeywords !== undefined) {
      const checked = validateCategoryInput({
        label: body.label,
        include: body.includeKeywords,
        exclude: body.excludeKeywords,
      });
      if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 });
      patch.label = checked.label;
      patch.include_keywords = checked.includeKeywords;
      patch.exclude_keywords = checked.excludeKeywords;
    }
    if (Object.keys(patch).length === 0) {
      return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
    }

    const row = await updateCategory(getServerSupabase(), slug, patch);
    if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ category: row });
  } catch (error) {
    return internalError(error, { route: "trends/categories" });
  }
}
