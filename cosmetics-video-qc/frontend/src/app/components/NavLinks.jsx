"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutDashboard, Sparkles, TrendingUp, PackageSearch, Settings, LogOut, Flame, Users } from "lucide-react";
import { useAccess } from "./AccessContext";
import { authorizePath, can } from "@/lib/access";
import { getBrowserSupabase } from "@/lib/supabaseBrowser";
import { navigateHard } from "@/lib/loginNavigation";

/**
 * The sidebar navigation (P4.1 guards).
 *
 * The signed-in user's email and name are never rendered: the sidebar shows the links,
 * the system status card and a Sign out button only. The session itself still lives in
 * the auth layer (middleware, server helpers, the login page).
 */
export default function NavLinks() {
  const pathname = usePathname();
  const [signingOut, setSigningOut] = useState(false);
  const access = useAccess();

  const links = [
    { href: "/", label: "Dashboard", icon: LayoutDashboard },
    { href: "/analyzer", label: "Analyzer", icon: Sparkles },
    { href: "/trends", label: "Trends", icon: Flame },
    { href: "/competitors", label: "Competitor Intel", icon: TrendingUp },
    { href: "/product-intel", label: "Product Intel", icon: PackageSearch },
    { href: "/settings", label: "Settings", icon: Settings },
    ...(can(access, "owner") ? [{ href: "/team", label: "Team", icon: Users }] : []),
  ].filter((link) => !access || authorizePath(link.href, access).type === "next");

  async function handleSignOut() {
    setSigningOut(true);
    const supabase = getBrowserSupabase();
    if (supabase) {
      const clearLocalSession = async () => {
        try {
          await supabase.auth.signOut({ scope: "local" });
        } catch {
          // Nothing else can be cleared locally.
        }
      };
      try {
        // Local scope only: signing out on this device must not revoke every
        // other session (global scope) for the account.
        const { error } = await supabase.auth.signOut({ scope: "local" });
        // A network failure must not strand the sidebar on "Signing out…".
        // Drop the local session copy so the next request is signed out even
        // when the server could not be reached, then leave the document.
        if (error) await clearLocalSession();
      } catch {
        await clearLocalSession();
      }
    }
    // Hard navigation drops the cached router tree and lets the middleware
    // evaluate the cleared cookie on a fresh document request.
    navigateHard("/login");
  }

  return (
    <>
      <nav style={{ flex: 1 }}>
        {links.map((link) => {
          const Icon = link.icon;
          const isActive =
            link.href === "/"
              ? pathname === "/"
              : pathname.startsWith(link.href);

          return (
            <Link
              key={link.href}
              href={link.href}
              className={`nav-item ${isActive ? "active" : ""}`}
            >
              <Icon size={18} />
              <span>{link.label}</span>
            </Link>
          );
        })}
      </nav>

      <div
        style={{
          borderTop: "1px solid var(--border-subtle)",
          paddingTop: "12px",
          marginTop: "12px",
          display: "flex",
          flexDirection: "column",
          gap: "8px",
        }}
      >
        <button
          type="button"
          onClick={handleSignOut}
          disabled={signingOut}
          className="nav-item"
          style={{
            background: "transparent",
            border: "none",
            cursor: signingOut ? "progress" : "pointer",
            width: "100%",
            textAlign: "left",
          }}
        >
          <LogOut size={18} />
          <span>{signingOut ? "Signing out…" : "Sign out"}</span>
        </button>
      </div>
    </>
  );
}

