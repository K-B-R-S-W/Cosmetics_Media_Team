"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import AuthShell from "@/app/components/AuthShell";
import {
  authButton,
  authError,
  authInput,
  authLabel,
  authMuted,
  authNotice,
  authTextLink,
} from "@/app/components/authStyles";
import { getBrowserSupabase } from "@/lib/supabaseBrowser";
import { resetRequestNotice } from "@/lib/authLink";

const NEUTRAL_NOTICE = "If that email belongs to a team account, a reset link is on its way";

export default function ForgotPasswordPage() {
  const emailRef = useRef(null);
  const submittingRef = useRef(false);
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState(null);
  const [extraNotice, setExtraNotice] = useState(null);

  async function handleSubmit(event) {
    event.preventDefault();
    if (submittingRef.current) return;
    setError(null);
    setExtraNotice(null);

    const address = email.trim();
    if (!address || !address.includes("@")) {
      setError("Enter a valid email address.");
      emailRef.current?.focus();
      return;
    }

    const supabase = getBrowserSupabase();
    if (!supabase) {
      setError("Password reset is not configured. Ask an administrator to set the Supabase keys.");
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(address);
      // Account existence is never revealed: the same neutral message is shown
      // for known and unknown addresses.
      setSubmitted(true);
      const notice = resetRequestNotice(resetError);
      if (notice) setExtraNotice(notice);
    } catch (resetError) {
      setSubmitted(true);
      const notice = resetRequestNotice(resetError);
      if (notice) setExtraNotice(notice);
    } finally {
      setLoading(false);
      submittingRef.current = false;
    }
  }

  return (
    <AuthShell
      title="Forgot password?"
      subtitle="Enter your team email address and we will send a password reset link."
    >
      <form onSubmit={handleSubmit} noValidate>
        <label htmlFor="forgot-email" style={authLabel}>
          Email
        </label>
        <input
          id="forgot-email"
          ref={emailRef}
          type="email"
          autoComplete="username"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            setSubmitted(false);
            setExtraNotice(null);
          }}
          disabled={loading}
          required
          style={authInput}
        />

        <div aria-live="polite" data-testid="forgot-message">
          {submitted ? <p style={authNotice}>{NEUTRAL_NOTICE}.</p> : null}
          {extraNotice ? <p style={authNotice}>{extraNotice}</p> : null}
        </div>
        <div aria-live="assertive" role="alert" data-testid="forgot-error">
          {error ? <p style={authError}>{error}</p> : null}
        </div>

        <button
          type="submit"
          data-testid="forgot-submit"
          disabled={loading}
          aria-busy={loading}
          style={{ ...authButton, cursor: loading ? "progress" : "pointer", opacity: loading ? 0.7 : 1 }}
        >
          {loading ? "Sending…" : "Send reset link"}
        </button>

        <p style={{ ...authMuted, marginTop: "18px", textAlign: "center" }}>
          Remembered it?{" "}
          <Link href="/login" style={authTextLink}>
            Back to sign in
          </Link>
        </p>
      </form>
    </AuthShell>
  );
}
