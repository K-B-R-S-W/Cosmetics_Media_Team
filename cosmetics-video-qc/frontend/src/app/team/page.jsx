"use client";

import { useState } from "react";
import { Clock, Users } from "lucide-react";
import UsersTab from "./UsersTab";
import TimeReportTab from "./TimeReportTab";
import { button, primaryButton } from "./teamStyles";

const TABS = [
  { id: "users", label: "Users", icon: Users },
  { id: "time", label: "Time report", icon: Clock },
];

export default function TeamPage() {
  const [tab, setTab] = useState("users");
  return (
    <div>
      <div style={{ marginBottom: "20px" }}>
        <h1 style={{ fontSize: "28px", fontWeight: 800, letterSpacing: "-0.5px" }}>Team</h1>
        <p style={{ color: "var(--text-secondary)", fontSize: "14px", marginTop: "4px" }}>
          Who can sign in, what each person can see, and how long they use the site. Only you can open this page.
        </p>
      </div>
      <div role="tablist" aria-label="Team" style={{ display: "flex", gap: "8px", marginBottom: "18px", flexWrap: "wrap" }}>
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`team-tab-${id}`}
            aria-selected={tab === id}
            aria-controls="team-panel"
            onClick={() => setTab(id)}
            style={tab === id ? primaryButton : button}
          >
            <Icon size={14} /> {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="team-panel" aria-labelledby={`team-tab-${tab}`}>
        {tab === "users" ? <UsersTab /> : <TimeReportTab />}
      </div>
    </div>
  );
}
