/**
 * The owner's "department access" on/off switch, stored in the `settings` table.
 *
 * Read by the edge middleware with a plain REST call and cached per instance. A
 * missing row means off (the state the feature ships in). A failed read keeps the
 * last value this instance saw; an instance that has never read one assumes on, so
 * an outage cannot silently open every area to everybody.
 */

export const SWITCH_SETTINGS_KEY = "department_access";
export const SWITCH_TTL_MS = 15_000;

export function switchFromRows(rows) {
  return Array.isArray(rows) && rows[0]?.value?.enabled === true;
}

export function createSwitchReader({
  fetchImpl = (...args) => fetch(...args),
  now = () => Date.now(),
  env = () => ({
    url: (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || "").trim(),
    key: (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim(),
  }),
} = {}) {
  let value = null;
  let readAt = -Infinity;

  return async function departmentAccessEnabled() {
    if (now() - readAt < SWITCH_TTL_MS && value !== null) return value;
    try {
      const { url, key } = env();
      if (!url || !key) throw new Error("not configured");
      const response = await fetchImpl(
        `${url}/rest/v1/settings?key=eq.${SWITCH_SETTINGS_KEY}&select=value`,
        {
          headers: { apikey: key, Authorization: `Bearer ${key}` },
          cache: "no-store",
          signal: AbortSignal.timeout(3000),
        },
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      value = switchFromRows(await response.json());
      readAt = now();
      return value;
    } catch {
      return value === null ? true : value;
    }
  };
}

export const departmentAccessEnabled = createSwitchReader();
