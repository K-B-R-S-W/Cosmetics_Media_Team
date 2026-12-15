import "./globals.css";
import Image from "next/image";
import NavLinks from "./components/NavLinks";
import SystemStatusBadge from "./components/SystemStatusBadge";
import { BRAND } from "@/lib/brand";

export const metadata = {
  title: `${BRAND.name} | Video Analyzer & Content Intelligence`,
  description: "AI-powered creative QC, competitor intelligence, and confidence-aware video performance prediction.",
  icons: BRAND.icons,
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        {BRAND.css ? <style>{BRAND.css}</style> : null}
        <div className="app-container">
          <aside className="sidebar">
            <div style={{ marginBottom: "36px", paddingLeft: "8px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                <Image
                  src={BRAND.logoSrc}
                  unoptimized={BRAND.logoSrc.startsWith("data:")}
                  alt={`${BRAND.name} Logo`}
                  width={38}
                  height={38}
                  style={{ objectFit: "contain", borderRadius: "8px" }}
                  priority
                />
                <div>
                  <h2 style={{ fontSize: "16px", fontWeight: "800", letterSpacing: "-0.3px" }}>{BRAND.name}</h2>
                  <p style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "600" }}>CONTENT INTELLIGENCE</p>
                </div>
              </div>
            </div>

            <NavLinks />

            <SystemStatusBadge />
          </aside>

          <main className="main-content">
            {children}
          </main>
        </div>
      </body>
    </html>
  );
}
