import { createClient } from "@supabase/supabase-js";

let serverClient = null;
// CHECKPOINT 13: one explicit seam for tests. `setServerSupabase` lets a contract
// test hand the REAL route handlers a fake client whose schema rules (such as
// migration 040's snapshot kind CHECK) are enforced, instead of mocking the HTTP
// request — which is how the 23514 violation went unseen. Passing null restores
// the normal service-role client. Nothing in production calls the setter.
let injectedClient = null;

export function getServerSupabase() {
  if (injectedClient) {
    return injectedClient;
  }
  if (serverClient) {
    return serverClient;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(
      "Missing Supabase server credentials. Ensure NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY are configured."
    );
  }

  serverClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  return serverClient;
}

/** Test seam only: inject a fake client, or `null` to restore the real one. */
export function setServerSupabase(client) {
  injectedClient = client || null;
  return injectedClient;
}
