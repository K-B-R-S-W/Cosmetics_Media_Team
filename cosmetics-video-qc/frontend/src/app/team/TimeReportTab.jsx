"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Clock, Download } from "lucide-react";
import { loginRedirectPath } from "@/lib/sessionFetch";
import { button, field, notice, primaryButton } from "./teamStyles";

function colomboDay(offsetDays = 0) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Colombo" })
    .format(Date.now() + offsetDays * 86_400_000);
}

function duration(minutes) {
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

const cell = { padding: "10px 12px", textAlign: "left", whiteSpace: "nowrap" };
const head = { ...cell, fontSize: "11px", fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.04em" };

export default function TimeReportTab() {
  const [from, setFrom] = useState(() => colomboDay(-6));
  const [to, setTo] = useState(() => colomboDay());
  const [state, setState] = useState({ status: "loading", rows: [], error: null });
  const requestId = useRef(0);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    setState((current) => ({ ...current, status: "loading", error: null }));
    try {
      const response = await fetch(`/api/team/time?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, { cache: "no-store" });
      if (response.status === 401) {
        window.location.assign(loginRedirectPath("/team"));
        return;
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "The report could not be loaded.");
      if (id === requestId.current) setState({ status: "ready", rows: data.rows || [], error: null });
    } catch (err) {
      if (id === requestId.current) setState({ status: "error", rows: [], error: err.message || "The report could not be loaded." });
    }
  }, [from, to]);

  useEffect(() => {
    load();
  }, [load]);

  const totals = useMemo(() => {
    const byEmail = new Map();
    for (const row of state.rows) {
      const entry = byEmail.get(row.email) || { email: row.email, department: row.department, minutes: 0, days: 0 };
      entry.minutes += row.minutes;
      entry.days += 1;
      byEmail.set(row.email, entry);
    }
    return [...byEmail.values()].sort((a, b) => b.minutes - a.minutes);
  }, [state.rows]);

  const csvHref = `/api/team/time?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&format=csv`;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <div className="glass-panel" style={{ padding: "18px", display: "flex", gap: "12px", alignItems: "flex-end", flexWrap: "wrap" }}>
        <label style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "11px", fontWeight: 700, color: "var(--text-muted)", flex: "1 1 150px", maxWidth: "220px" }}>
          FROM
          <input type="date" value={from} max={to} onChange={(event) => event.target.value && setFrom(event.target.value)} style={field} data-testid="time-from" />
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "11px", fontWeight: 700, color: "var(--text-muted)", flex: "1 1 150px", maxWidth: "220px" }}>
          TO
          <input type="date" value={to} min={from} max={colomboDay()} onChange={(event) => event.target.value && setTo(event.target.value)} style={field} data-testid="time-to" />
        </label>
        {state.status === "ready" && state.rows.length > 0 && (
          <a href={csvHref} download style={primaryButton} data-testid="time-download">
            <Download size={14} /> Download for Excel
          </a>
        )}
      </div>

      {state.status === "error" && (
        <div role="alert" style={notice("error")} data-testid="time-error">
          <AlertTriangle size={16} style={{ flexShrink: 0 }} />
          <span style={{ flex: 1 }}>{state.error}</span>
          <button type="button" style={button} onClick={load}>Retry</button>
        </div>
      )}

      {state.status === "loading" && (
        <p role="status" style={{ color: "var(--text-secondary)", fontSize: "13px" }}>Loading the report…</p>
      )}

      {state.status === "ready" && state.rows.length === 0 && (
        <div className="glass-panel" data-testid="time-empty" style={{ padding: "36px 20px", textAlign: "center" }}>
          <Clock size={28} color="var(--text-muted)" style={{ margin: "0 auto 8px" }} />
          <p style={{ fontSize: "13px", fontWeight: 700 }}>No time recorded for these dates</p>
          <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>
            Time is counted from the day this feature went live, while staff have the site open. Your own time is not recorded.
          </p>
        </div>
      )}

      {state.status === "ready" && state.rows.length > 0 && (
        <>
          <div className="glass-panel" style={{ padding: "18px" }}>
            <h2 style={{ fontSize: "16px", fontWeight: 800, marginBottom: "12px" }}>Total per person</h2>
            <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: "8px", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 230px), 1fr))" }}>
              {totals.map((person) => (
                <li key={person.email} data-testid="time-total" style={{ padding: "12px", borderRadius: "10px", background: "rgba(0,0,0,0.18)", border: "1px solid var(--border-subtle)", minWidth: 0 }}>
                  <span style={{ display: "block", fontSize: "12px", fontWeight: 700, overflowWrap: "anywhere" }}>{person.email}</span>
                  <span style={{ display: "block", fontSize: "11px", color: "var(--text-muted)" }}>{person.department || "No department"}</span>
                  <strong style={{ display: "block", fontSize: "20px", marginTop: "6px", fontVariantNumeric: "tabular-nums" }}>{duration(person.minutes)}</strong>
                  <span style={{ fontSize: "11px", color: "var(--text-secondary)" }}>{person.days} {person.days === 1 ? "day" : "days"}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="glass-panel" style={{ padding: "18px" }}>
            <h2 style={{ fontSize: "16px", fontWeight: 800, marginBottom: "4px" }}>Day by day</h2>
            <p style={{ fontSize: "11px", color: "var(--text-muted)", marginBottom: "10px" }}>Sri Lanka time</p>
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px", fontVariantNumeric: "tabular-nums" }}>
                <thead>
                  <tr>
                    <th scope="col" style={head}>Date</th>
                    <th scope="col" style={head}>Person</th>
                    <th scope="col" style={head}>Department</th>
                    <th scope="col" style={{ ...head, textAlign: "right" }}>Time on site</th>
                    <th scope="col" style={head}>First seen</th>
                    <th scope="col" style={head}>Last seen</th>
                  </tr>
                </thead>
                <tbody>
                  {state.rows.map((row) => (
                    <tr key={`${row.day}-${row.email}`} data-testid="time-row" style={{ borderTop: "1px solid var(--border-subtle)" }}>
                      <td style={cell}>{row.day}</td>
                      <td style={cell}>{row.email}</td>
                      <td style={{ ...cell, color: "var(--text-secondary)" }}>{row.department || "—"}</td>
                      <td style={{ ...cell, textAlign: "right", fontWeight: 700 }}>{duration(row.minutes)}</td>
                      <td style={cell}>{row.firstSeen}</td>
                      <td style={cell}>{row.lastSeen}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
