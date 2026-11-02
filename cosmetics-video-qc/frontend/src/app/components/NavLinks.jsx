"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { LayoutDashboard, Sparkles, TrendingUp, Settings, LogOut } from "lucide-react";
import { getBrowserSupabase } from "@/lib/supabaseBrowser";

export default function NavLinks() {
  const pathname = usePathname();
  const router = useRouter();
  const [email, setEmail] = useState(null);
  const [signingOut, setSigningOut] = useState(false);

  const links = [
    { href: "/", label: "Dashboard", icon: LayoutDashboard },
    { href: "/analyzer", label: "Analyzer", icon: Sparkles },
    { href: "/competitors", label: "Competitor Intel", icon: TrendingUp },
    { href: "/settings", label: "Settings", icon: Settings },
  ];

  useEffect(() => {
    let cancelled = false;
    const supabase = getBrowserSupabase();
    if (!supabase) return undefined;
    supabase.auth
      .getUser()
      .then(({ data }) => {
        if (!cancelled) setEmail(data?.user?.email || null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSignOut() {
    setSigningOut(true);
    const supabase = getBrowserSupabase();
    if (supabase) {
      try {
        await supabase.auth.signOut();
      } catch {
        // The redirect below still clears the local view.
      }
    }
    router.replace("/login");
    router.refresh();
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
        {email ? (
          <p
            title={email}
            style={{
              fontSize: "11px",
              color: "var(--text-muted)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {email}
          </p>
        ) : null}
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

