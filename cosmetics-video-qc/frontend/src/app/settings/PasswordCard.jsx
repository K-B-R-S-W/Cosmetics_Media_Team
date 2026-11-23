"use client";

import { useEffect, useRef, useState } from "react";
import PasswordField from "@/app/components/PasswordField";
import { authButton, authRules } from "@/app/components/authStyles";
import { getBrowserSupabase } from "@/lib/supabaseBrowser";
import { passwordIssues, passwordRuleStates } from "@/lib/passwordPolicy";
import { passwordUpdateErrorMessage } from "@/lib/authLink";

export default function PasswordCard() {
  const passwordRef = useRef(null);
  const confirmRef = useRef(null);
  const submittingRef = useRef(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState(null);

  const rules = passwordRuleStates({ password, confirm, email });

  useEffect(() => {
    let alive = true;
    const supabase = getBrowserSupabase();
    if (!supabase) return undefined;
    supabase.auth.getUser()
      .then(({ data }) => {
        if (alive) setEmail(data?.user?.email || "");
      })
      .catch(() => {
        if (alive) setEmail("");
      });
    return () => {
      alive = false;
    };
  }, []);

  async function handleSubmit(event) {
    event.preventDefault();
    if (submittingRef.current) return;
    setError(null);
    setMessage(null);

    const issues = passwordIssues({ password, confirm, email });
    if (issues.length) {
      setError(issues[0].message);
      if (issues[0].code === "mismatch") confirmRef.current?.focus();
      else passwordRef.current?.focus();
      return;
    }

    const supabase = getBrowserSupabase();
    if (!supabase) {
      setError("Password change is not configured. Ask an administrator to set the Supabase keys.");
      return;
    }

    submittingRef.current = true;
    setSaving(true);
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) {
        setError(passwordUpdateErrorMessage(updateError));
        return;
      }
      setPassword("");
      setConfirm("");
      setMessage("Password updated.");
    } catch (updateError) {
      setError(passwordUpdateErrorMessage(updateError));
    } finally {
      setSaving(false);
      submittingRef.current = false;
    }
  }

  return (
    <div data-testid="password-card">
      <h3 style={{ fontSize: "18px", fontWeight: "700", marginBottom: "6px" }}>Change password</h3>
      <p style={{ fontSize: "13px", color: "var(--text-muted)", marginBottom: "24px" }}>
        Choose a new password for your team account. You stay signed in after it is saved.
      </p>

      <div style={{ maxWidth: "560px" }}>
        <form onSubmit={handleSubmit} noValidate>
          <PasswordField
            id="settings-new-password"
            label="New password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            inputRef={passwordRef}
            describedBy="settings-password-rules"
            disabled={saving}
          />
          <PasswordField
            id="settings-confirm-password"
            label="Confirm password"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            inputRef={confirmRef}
            describedBy="settings-password-rules"
            disabled={saving}
          />

          <ul id="settings-password-rules" style={authRules} aria-label="Password rules">
            {rules.map((rule) => (
              <li
                key={rule.id}
                data-rule={rule.id}
                data-met={rule.met ? "true" : "false"}
                aria-label={`${rule.label}: ${rule.met ? "met" : "not met"}`}
                style={{
                  display: "flex",
                  alignItems: "baseline",
                  gap: "7px",
                  color: rule.met ? "var(--pass)" : "var(--text-muted)",
                }}
              >
                <span aria-hidden="true">{rule.met ? "✓" : "•"}</span>
                <span>{rule.label}</span>
              </li>
            ))}
          </ul>

          <div aria-live="assertive" role="alert">
            {error ? (
              <p data-testid="password-message" style={{ color: "var(--must-fix)", fontSize: "13px", marginBottom: "14px" }}>
                {error}
              </p>
            ) : null}
          </div>
          <div aria-live="polite">
            {message ? (
              <p data-testid="password-message" style={{ color: "var(--pass)", fontSize: "13px", marginBottom: "14px" }}>
                {message}
              </p>
            ) : null}
          </div>

          <button
            type="submit"
            data-testid="password-submit"
            disabled={saving}
            aria-busy={saving}
            style={{
              ...authButton,
              width: "auto",
              padding: "10px 24px",
              cursor: saving ? "progress" : "pointer",
              opacity: saving ? 0.7 : 1,
            }}
          >
            {saving ? "Saving…" : "Update password"}
          </button>
        </form>
      </div>
    </div>
  );
}
