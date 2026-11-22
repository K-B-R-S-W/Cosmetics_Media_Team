import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";

/**
 * Cookie-based Supabase client (anon key) for route handlers and server components.
 * Server-only data access keeps using lib/supabaseServer.js (service role).
 */
export async function getAuthSupabase() {
  const cookieStore = await cookies();
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
  const key = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim();

  return createServerClient(url, key, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => {
            cookieStore.set(name, value, options);
          });
        } catch {
          // Called from a server component render: middleware refreshes the session.
        }
      },
    },
  });
}

/** The signed-in user for the current request, or null. Always uses getUser(). */
export async function getCurrentUser() {
  try {
    const supabase = await getAuthSupabase();
    const { data } = await supabase.auth.getUser();
    return data?.user ?? null;
  } catch {
    return null;
  }
}
