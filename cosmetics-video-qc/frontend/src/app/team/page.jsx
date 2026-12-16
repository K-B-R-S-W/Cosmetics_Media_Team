"use client";

import UsersTab from "./UsersTab";

export default function TeamPage() {
  return (
    <div>
      <div style={{ marginBottom: "24px" }}>
        <h1 style={{ fontSize: "28px", fontWeight: 800, letterSpacing: "-0.5px" }}>Team</h1>
        <p style={{ color: "var(--text-secondary)", fontSize: "14px", marginTop: "4px" }}>
          Who can sign in, and what each person can see. Only you can open this page.
        </p>
      </div>
      <UsersTab />
    </div>
  );
}
