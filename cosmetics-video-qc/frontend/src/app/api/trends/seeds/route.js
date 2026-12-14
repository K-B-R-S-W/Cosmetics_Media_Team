import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { createSeed, deleteSeed, listCategories, listSeeds, seedCounts, setSeedActive, updateSeed, listItems } from "@/lib/trends/items.js";
import {
  kindsForPlatform,
  normalizeRegion,
  normalizeSeedTerm,
  SEED_KINDS,
  validateSeed,
} from "@/lib/trends/seeds.js";
import { SCANNABLE_PLATFORMS } from "@/lib/trends/constants.js";
import { slugifyCategory } from "@/lib/trends/categories.js";

/** A category is a slug or null; anything else is refused rather than stored. */
function cleanCategory(value) {
  if (value === null || value === undefined || value === "") return { ok: true, value: null };
  const slug = slugifyCategory(value);
  return slug ? { ok: true, value: slug } : { ok: false };
}

export const dynamic = "force-dynamic";
export const revalidate = 0;

const EMPTY_COUNTS = { found: 0, hidden: 0, shortlisted: 0 };

/** Settings -> Trends sources: the seed list with per-seed counts. */
export async function GET() {
  try {
    const supabase = getServerSupabase();
    const [seeds, items] = await Promise.all([listSeeds(supabase), listItems(supabase, { limit: 5000 })]);
    const counts = seedCounts(items);
    // Best effort: the sources list works without categories (migration 068).
    const categories = await listCategories(supabase).catch(() => []);
    return NextResponse.json({
      categories,
      seeds: seeds.map((seed) => ({
        ...seed,
        // Counts are keyed by the normalised term, so a re-cased edit still matches.
        counts: counts[normalizeSeedTerm(seed.term)] || EMPTY_COUNTS,
      })),
    });
  } catch (error) {
    return internalError(error, { route: "trends/seeds" });
  }
}

/** Add one source. The term is normalised and the (term, kind) pair is unique. */
export async function POST(request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const term = normalizeSeedTerm(body.term);
    if (!term) return NextResponse.json({ error: "Enter a search term" }, { status: 400 });
    if (term.length > 80) {
      return NextResponse.json({ error: "Keep the term under 80 characters" }, { status: 400 });
    }
    const platform = String(body.platform || "tiktok").toLowerCase();
    if (!SCANNABLE_PLATFORMS.includes(platform)) {
      return NextResponse.json({ error: "That platform cannot be scanned yet" }, { status: 400 });
    }
    const kind = String(body.kind || kindsForPlatform(platform)[0]).toLowerCase();
    if (!SEED_KINDS.includes(kind) || !kindsForPlatform(platform).includes(kind)) {
      return NextResponse.json({ error: "That source type does not belong to this platform" }, { status: 400 });
    }
    const checked = validateSeed({ term, kind, platform });
    if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 });
    const category = cleanCategory(body.category);
    if (!category.ok) return NextResponse.json({ error: "Invalid category" }, { status: 400 });

    const supabase = getServerSupabase();
    const existing = await listSeeds(supabase);
    if (existing.some((seed) => normalizeSeedTerm(seed.term) === term && seed.kind === kind)) {
      return NextResponse.json(
        { error: "That source is already in the list" },
        { status: 409 },
      );
    }

    const seed = await createSeed(supabase, {
      term,
      kind,
      isActive: body.isActive !== false,
      platform,
      category: category.value,
      region: normalizeRegion(body.region),
    });
    return NextResponse.json({ seed: { ...seed, counts: EMPTY_COUNTS } }, { status: 201 });
  } catch (error) {
    return internalError(error, { route: "trends/seeds" });
  }
}

/**
 * Edit or switch off one source.
 *
 * Switching off is the reversible pause. Deleting a source is the separate DELETE
 * below, which the owner approved for exactly one `trend_seeds` row per request.
 * `isActive` alone is the toggle; `term` and `kind` are the edit.
 */
export async function PATCH(request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const seedId = Number(body.seedId);
    if (!Number.isInteger(seedId) || seedId <= 0) {
      return NextResponse.json({ error: "seedId is required" }, { status: 400 });
    }

    const supabase = getServerSupabase();

    if (
      typeof body.isActive === "boolean"
      && body.term === undefined
      && body.kind === undefined
      && body.category === undefined
      && body.region === undefined
    ) {
      const row = await setSeedActive(supabase, seedId, body.isActive);
      if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
      return NextResponse.json({ seed: row });
    }

    const patch = {};
    if (body.term !== undefined) {
      const term = normalizeSeedTerm(body.term);
      if (!term) return NextResponse.json({ error: "Enter a search term" }, { status: 400 });
      if (term.length > 80) {
        return NextResponse.json({ error: "Keep the term under 80 characters" }, { status: 400 });
      }
      patch.term = term;
    }
    if (body.kind !== undefined) {
      const kind = String(body.kind || "").toLowerCase();
      if (!SEED_KINDS.includes(kind)) {
        return NextResponse.json({ error: "That source type is not valid" }, { status: 400 });
      }
      patch.kind = kind;
    }
    if (body.category !== undefined) {
      const category = cleanCategory(body.category);
      if (!category.ok) return NextResponse.json({ error: "Invalid category" }, { status: 400 });
      patch.category = category.value;
    }
    if (body.region !== undefined) patch.region = normalizeRegion(body.region);
    if (typeof body.isActive === "boolean") patch.is_active = body.isActive;
    if (Object.keys(patch).length === 0) {
      return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
    }

    // Refuse a rename onto an existing pair instead of letting the unique index
    // surface as a 500.
    if (patch.term !== undefined || patch.kind !== undefined) {
      const seeds = await listSeeds(supabase);
      const current = seeds.find((seed) => Number(seed.id) === seedId);
      if (!current) return NextResponse.json({ error: "Not found" }, { status: 404 });
      const term = patch.term ?? normalizeSeedTerm(current.term);
      const kind = patch.kind ?? current.kind;
      const clash = seeds.some(
        (seed) => Number(seed.id) !== seedId
          && normalizeSeedTerm(seed.term) === term
          && seed.kind === kind,
      );
      if (clash) return NextResponse.json({ error: "That source is already in the list" }, { status: 409 });
    }

    const row = await updateSeed(supabase, seedId, patch);
    if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ seed: row });
  } catch (error) {
    return internalError(error, { route: "trends/seeds" });
  }
}

/**
 * Delete ONE source (approved for this prompt only).
 *
 * The boundaries, and nothing else happens:
 *   - an authenticated user is required;
 *   - a seed id must be in the body;
 *   - exactly one `trend_seeds` row is deleted, matched by that id;
 *   - an unknown id is a 404, not a silent success;
 *   - no other table is named — `trend_items.found_by` is a plain TEXT[] with no
 *     foreign key, so the reels and the run history keep their terms;
 *   - no cover or video object is touched.
 */
export async function DELETE(request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const seedId = Number(body.seedId);
    if (!Number.isInteger(seedId) || seedId <= 0) {
      return NextResponse.json({ error: "seedId is required" }, { status: 400 });
    }

    const supabase = getServerSupabase();
    const removed = await deleteSeed(supabase, seedId);
    if (!removed) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ seed: removed, deleted: true });
  } catch (error) {
    return internalError(error, { route: "trends/seeds" });
  }
}
