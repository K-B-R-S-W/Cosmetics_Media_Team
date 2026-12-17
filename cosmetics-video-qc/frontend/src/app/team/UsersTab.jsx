"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Plus, ShieldCheck, ShieldOff } from "lucide-react";
import { DEPARTMENTS } from "@/lib/access";
import { loginRedirectPath } from "@/lib/sessionFetch";
import { button, field, notice, primaryButton } from "./teamStyles";

const STATUS = {
  active: { label: "Active", color: "#34d399" },
  invited: { label: "Invited", color: "#fbbf24" },
  blocked: { label: "Blocked", color: "#f87171" },
};

async function call(url, method = "GET", body) {
  let response;
  try {
    response = await fetch(url, {
      method,
      cache: "no-store",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("Network error. Check your connection and try again.");
  }
  if (response.status === 401) {
    window.location.assign(loginRedirectPath("/team"));
    throw new Error("Your session expired.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "The request failed. Please try again.");
  return data;
}

export default function UsersTab() {
  const [users, setUsers] = useState(null);
  const [enabled, setEnabled] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [email, setEmail] = useState("");
  const [department, setDepartment] = useState("");
  // { key, text, run } while a consequential action waits for a second click.
  const [confirm, setConfirm] = useState(null);

  const load = useCallback(async () => {
    try {
      const data = await call("/api/team/users");
      setUsers(data.users || []);
      setEnabled(data.enabled === true);
      setLoadError(null);
    } catch (err) {
      setLoadError(err.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function act(action, success) {
    setBusy(true);
    setMessage(null);
    setConfirm(null);
    try {
      await action();
      setMessage({ tone: "ok", text: success });
    } catch (err) {
      setMessage({ tone: "error", text: err.message });
    }
    await load();
    setBusy(false);
  }

  function addPerson(event) {
    event.preventDefault();
    const address = email.trim();
    if (!address || !department) {
      setMessage({ tone: "error", text: "Enter the email address and choose a department." });
      return;
    }
    act(async () => {
      await call("/api/team/users", "POST", { email: address, department });
      setEmail("");
      setDepartment("");
      setAdding(false);
    }, `Invite sent to ${address}.`);
  }

  const patch = (user, body) => () => call(`/api/team/users/${user.id}`, "PATCH", body);

  if (loadError && users === null) {
    return (
      <div role="alert" style={notice("error")} data-testid="team-users-error">
        <AlertTriangle size={16} style={{ flexShrink: 0 }} />
        <span style={{ flex: 1 }}>{loadError}</span>
        <button type="button" style={button} onClick={load}>Retry</button>
      </div>
    );
  }
  if (users === null) {
    return <p style={{ color: "var(--text-secondary)", fontSize: "13px" }}>Loading people…</p>;
  }

  const unassigned = users.filter((u) => !u.owner && !u.department && u.status !== "blocked").length;
  const askSwitch = () => setConfirm({
    key: "switch",
    text: enabled
      ? "Everyone who can sign in will see every area again, except this Team page."
      : unassigned
        ? `${unassigned} ${unassigned === 1 ? "person has" : "people have"} no department yet and will see "No access yet" until you give them one.`
        : "Each person will see only their own department's areas, within about 15 seconds.",
    run: () => act(
      () => call("/api/team/access", "PUT", { enabled: !enabled }),
      enabled ? "Department access is off." : "Department access is on. It reaches everyone within about 15 seconds.",
    ),
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <div className="glass-panel" style={{ padding: "18px", display: "flex", flexDirection: "column", gap: "12px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
          {enabled ? <ShieldCheck size={22} color="#34d399" /> : <ShieldOff size={22} color="#94a3b8" />}
          <div style={{ flex: "1 1 220px", minWidth: 0 }}>
            <p style={{ fontSize: "14px", fontWeight: 800 }} data-testid="team-switch-state">
              Department access is {enabled ? "on" : "off"}
            </p>
            <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "2px" }}>
              {enabled ? "Each person sees only their department's areas." : "Everyone who can sign in sees every area."}
            </p>
          </div>
          <button type="button" style={enabled ? button : primaryButton} disabled={busy} onClick={askSwitch} data-testid="team-switch">
            {enabled ? "Turn off" : "Turn on"}
          </button>
        </div>
        {confirm?.key === "switch" && <Confirm confirm={confirm} onCancel={() => setConfirm(null)} />}
      </div>

      {message && (
        <div role={message.tone === "error" ? "alert" : "status"} style={notice(message.tone)} data-testid="team-message">
          {message.text}
        </div>
      )}

      <div className="glass-panel" style={{ padding: "18px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
          <h2 style={{ fontSize: "16px", fontWeight: 800 }}>People</h2>
          {!adding && (
            <button type="button" style={primaryButton} onClick={() => setAdding(true)} data-testid="team-add">
              <Plus size={14} /> Add person
            </button>
          )}
        </div>

        {adding && (
          <form onSubmit={addPerson} noValidate data-testid="team-add-form" style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginTop: "14px" }}>
            <input
              type="email"
              aria-label="Email address"
              placeholder="name@company.lk"
              autoComplete="off"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              style={{ ...field, flex: "2 1 220px" }}
            />
            <select aria-label="Department" value={department} onChange={(event) => setDepartment(event.target.value)} style={{ ...field, flex: "1 1 170px" }}>
              <option value="">Choose a department</option>
              {DEPARTMENTS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
            </select>
            <button type="submit" style={primaryButton} disabled={busy}>{busy ? "Sending…" : "Send invite"}</button>
            <button type="button" style={button} disabled={busy} onClick={() => setAdding(false)}>Cancel</button>
          </form>
        )}

        {users.length === 0 ? (
          <p style={{ fontSize: "13px", color: "var(--text-secondary)", marginTop: "16px" }}>No accounts yet.</p>
        ) : (
          <ul style={{ listStyle: "none", padding: 0, margin: "14px 0 0", display: "flex", flexDirection: "column", gap: "8px" }}>
            {users.map((user) => (
              <li key={user.id} data-testid="team-user" data-email={user.email} style={{ padding: "12px", borderRadius: "10px", background: "rgba(0,0,0,0.18)", border: "1px solid var(--border-subtle)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                  <div style={{ flex: "2 1 220px", minWidth: 0 }}>
                    <span style={{ display: "block", fontSize: "13px", fontWeight: 700, overflowWrap: "anywhere" }}>{user.email}</span>
                    <span style={{ fontSize: "11px", fontWeight: 700, color: STATUS[user.status]?.color }}>{STATUS[user.status]?.label}</span>
                  </div>
                  {user.owner ? (
                    <span style={{ fontSize: "12px", fontWeight: 700, color: "var(--text-secondary)" }}>Owner · full access</span>
                  ) : (
                    <>
                      <select
                        aria-label={`Department for ${user.email}`}
                        value={user.department || ""}
                        disabled={busy}
                        onChange={(event) => act(
                          patch(user, { action: "department", department: event.target.value || null }),
                          `Department saved for ${user.email}.`,
                        )}
                        style={{ ...field, flex: "1 1 170px", maxWidth: "240px" }}
                      >
                        <option value="">No department</option>
                        {DEPARTMENTS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                      </select>
                      {user.status === "invited" && (
                        <button type="button" style={button} disabled={busy} onClick={() => act(patch(user, { action: "resend" }), `Invite sent again to ${user.email}.`)}>
                          Resend invite
                        </button>
                      )}
                      {user.status === "blocked" ? (
                        <button type="button" style={button} disabled={busy} onClick={() => act(patch(user, { action: "unblock" }), `${user.email} can sign in again.`)}>
                          Re-enable
                        </button>
                      ) : (
                        <button
                          type="button"
                          style={{ ...button, color: "#f87171" }}
                          disabled={busy}
                          onClick={() => setConfirm({
                            key: user.id,
                            text: `${user.email} will be signed out and will not be able to sign in. Their time history is kept, and you can re-enable them later.`,
                            run: () => act(patch(user, { action: "block" }), `${user.email} is blocked.`),
                          })}
                        >
                          Block
                        </button>
                      )}
                    </>
                  )}
                </div>
                {confirm?.key === user.id && <Confirm confirm={confirm} onCancel={() => setConfirm(null)} />}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Confirm({ confirm, onCancel }) {
  return (
    <div style={{ ...notice("warn"), marginTop: "10px", flexWrap: "wrap" }} data-testid="team-confirm">
      <span style={{ flex: "1 1 220px" }}>{confirm.text}</span>
      <button type="button" style={primaryButton} onClick={confirm.run}>Confirm</button>
      <button type="button" style={button} onClick={onCancel}>Cancel</button>
    </div>
  );
}
