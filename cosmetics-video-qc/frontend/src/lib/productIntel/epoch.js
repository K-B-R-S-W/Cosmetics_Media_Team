// Shared epoch bump for server routes that write Product Intel rows without a
// scan. A bump failure is logged via the returned error and never thrown, so a
// completed mutation is not reported as failed because the token write failed.

export async function bumpEpoch(supabase, reason) {
  try {
    const { data, error } = await supabase
      .from("product_intel_data_epoch")
      .select("epoch")
      .eq("id", 1)
      .limit(1);
    if (error) return { ok: false, error: error.message };
    const current = Number(data?.[0]?.epoch || 1);
    const now = new Date().toISOString();
    const { error: updateError } = await supabase
      .from("product_intel_data_epoch")
      .update({
        epoch: current + 1,
        reason: String(reason || "mutation").slice(0, 200),
        bumped_at: now,
        updated_at: now,
      })
      .eq("id", 1);
    if (updateError) return { ok: false, error: updateError.message };
    return { ok: true, epoch: current + 1 };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}
