import { isUuid } from "./ids.js";

const MIGRATION_056_ERROR_PATTERN = /cancel_requested|competitor_check_runs_status_check|check constraint|does not exist/i;

export function isMissingMigration056Error(error) {
  const message = String(error?.message || error || "");
  return MIGRATION_056_ERROR_PATTERN.test(message);
}

export async function stopCheckRunHandler({ runId, user, supabase, now = () => new Date().toISOString() }) {
  if (!isUuid(runId)) {
    return { status: 400, body: { error: "Invalid check run id" } };
  }
  if (!user) {
    return { status: 401, body: { error: "Unauthorized" } };
  }

  const { data: rows, error: readError } = await supabase
    .from("competitor_check_runs")
    .select("id,status")
    .eq("id", runId)
    .limit(1);

  if (readError) {
    return { status: 500, body: { error: "Could not read check run status" } };
  }
  const row = rows?.[0];
  const currentStatus = String(row?.status || "").toLowerCase();
  if (!row || !["queued", "running"].includes(currentStatus)) {
    return { status: 409, body: { error: "The check is no longer active" } };
  }

  if (currentStatus === "queued") {
    const { data: updated, error: updateError } = await supabase
      .from("competitor_check_runs")
      .update({
        status: "cancelled",
        finished_at: now(),
        error_message: "Stopped before it started",
      })
      .eq("id", runId)
      .eq("status", "queued")
      .select("id,status");

    if (updateError) {
      if (isMissingMigration056Error(updateError)) {
        return { status: 503, body: { error: "Stop needs migration 056", needsMigration: "056" } };
      }
      return { status: 500, body: { error: "Could not stop the check" } };
    }
    if (!updated?.length) {
      return { status: 409, body: { error: "The check is no longer active" } };
    }
    return {
      status: 200,
      body: { success: true, runId, status: "cancelled", cancelRequested: true },
    };
  }

  const { data: updated, error: updateError } = await supabase
    .from("competitor_check_runs")
    .update({ cancel_requested: true })
    .eq("id", runId)
    .eq("status", "running")
    .select("id,status");

  if (updateError) {
    if (isMissingMigration056Error(updateError)) {
      return { status: 503, body: { error: "Stop needs migration 056", needsMigration: "056" } };
    }
    return { status: 500, body: { error: "Could not stop the check" } };
  }
  if (!updated?.length) {
    return { status: 409, body: { error: "The check is no longer active" } };
  }
  return {
    status: 200,
    body: { success: true, runId, status: "running", cancelRequested: true },
  };
}
