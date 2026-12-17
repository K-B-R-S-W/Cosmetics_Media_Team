"use client";

import { useState } from "react";
import AuthShell from "@/app/components/AuthShell";
import { authButton } from "@/app/components/authStyles";
import { getBrowserSupabase } from "@/lib/supabaseBrowser";
import { navigateHard } from "@/lib/loginNavigation";

export default function NoAccessPage() {
  const [signingOut, setSigningOut] = useState(false);

  async function signOut() {
    setSigningOut(true);
    try {
      await getBrowserSupabase()?.auth.signOut({ scope: "local" });
    } catch {
      // Leaving for /login is all that is left to do.
    }
    navigateHard("/login");
  }

  return (
    <AuthShell
      title="No access yet"
      subtitle="Your account has not been given a department. Ask the administrator to give you access, then sign in again."
    >
      <button type="button" style={authButton} disabled={signingOut} onClick={signOut}>
        {signingOut ? "Signing out…" : "Sign out"}
      </button>
    </AuthShell>
  );
}
