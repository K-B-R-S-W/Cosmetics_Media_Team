/**
 * Company isolation for the hosted app: the twin of backend/company_guard.py.
 * COMPANY_KEY (env) must equal the `company_key` row in this database's `settings`.
 * Unset COMPANY_KEY = guard off. Used by the cron routes, the only unattended writers.
 * A database that cannot be read never blocks: only a definite mismatch does.
 */
const KEY_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;

export function normaliseCompanyKey(value) {
  const text = String(value ?? "").trim().toLowerCase();
  return text || null;
}

export async function checkCompany(supabase, env = process.env) {
  const expected = normaliseCompanyKey(env.COMPANY_KEY);
  if (!expected) return { ok: true, status: "disabled" };
  if (!KEY_RE.test(expected)) return { ok: false, status: "bad_key", message: "COMPANY_KEY is not a valid company key." };
  let rows;
  try {
    const { data, error } = await supabase.from("settings").select("value").eq("key", "company_key").limit(1);
    if (error) return { ok: true, status: "unchecked" };
    rows = data || [];
  } catch (_) {
    return { ok: true, status: "unchecked" };
  }
  const raw = rows[0]?.value;
  const found = normaliseCompanyKey(raw && typeof raw === "object" ? raw.key : raw);
  if (found === expected) return { ok: true, status: "ok" };
  if (found) {
    return { ok: false, status: "mismatch", message: `This deployment is '${expected}' but its database belongs to '${found}'.` };
  }
  // No key in the database: the backend writes it on a fresh database or `db.company_init` does.
  return { ok: true, status: "unlabelled" };
}
