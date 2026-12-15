"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { getBrowserSupabase } from "@/lib/supabaseBrowser";
import { signInErrorMessage } from "@/lib/loginErrors";
import { BRAND } from "@/lib/brand";
import {
  LOGIN_NAVIGATION_TIMEOUT_MESSAGE,
  LOGIN_NAVIGATION_TIMEOUT_MS,
  loginTargetFromSearch,
  navigateHard,
} from "@/lib/loginNavigation";

const overlay = {
  position: "fixed",
  inset: 0,
  zIndex: 1000,
  backgroundColor: "var(--bg-primary)",
  backgroundImage: BRAND.authBackground,
  backgroundSize: "cover",
  backgroundPosition: "center",
  backgroundRepeat: "no-repeat",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "24px",
};

const card = {
  width: "100%",
  maxWidth: "380px",
  background: "var(--bg-card)",
  border: "1px solid var(--border-subtle)",
  borderRadius: "var(--radius-lg)",
  boxShadow: "var(--glass-shadow)",
  padding: "32px",
};

const label = {
  display: "block",
  fontSize: "12px",
  fontWeight: 700,
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  color: "var(--text-muted)",
  marginBottom: "6px",
};

const input = {
  width: "100%",
  padding: "11px 12px",
  borderRadius: "var(--radius-sm)",
  border: "1px solid var(--border-subtle)",
  background: "var(--bg-tertiary)",
  color: "var(--text-primary)",
  fontSize: "14px",
  marginBottom: "16px",
};

function LoginForm() {
  const searchParams = useSearchParams();
  const emailRef = useRef(null);
  const submittingRef = useRef(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    emailRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!loading) return undefined;
    // The redirect normally unmounts this page before the timer fires. If it
    // has not navigated after 15 seconds, let the user retry instead of
    // leaving a permanently disabled button.
    const timer = setTimeout(() => {
      setError(LOGIN_NAVIGATION_TIMEOUT_MESSAGE);
      setLoading(false);
      submittingRef.current = false;
    }, LOGIN_NAVIGATION_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [loading]);

  async function handleSubmit(event) {
    event.preventDefault();
    // A ref blocks the second click before React has re-rendered the disabled button.
    if (submittingRef.current) return;
    setError(null);

    const supabase = getBrowserSupabase();
    if (!supabase) {
      setError("Sign-in is not configured. Ask an administrator to set the Supabase keys.");
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    try {
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (signInError) {
        setError(signInErrorMessage(signInError));
        setLoading(false);
        submittingRef.current = false;
        return;
      }
      // Keep the button disabled and "Signing in..." visible until the new
      // document unloads this page. A hard navigation (not a client-router
      // transition) makes the middleware read the freshly written session
      // cookie and drops the cached router tree that caused the redirect back
      // to /login.
      navigateHard(loginTargetFromSearch(searchParams.toString()));
    } catch (err) {
      setError(signInErrorMessage(err));
      setLoading(false);
      submittingRef.current = false;
    }
  }

  return (
    <div style={overlay}>
      <form style={card} onSubmit={handleSubmit} noValidate>
        <h1 style={{ fontSize: "20px", fontWeight: 800, marginBottom: "4px" }}>{BRAND.name}</h1>
        <p style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "24px" }}>
          CONTENT INTELLIGENCE — MEDIA TEAM SIGN IN
        </p>

        <label style={label} htmlFor="login-email">
          Email
        </label>
        <input
          id="login-email"
          ref={emailRef}
          style={input}
          type="email"
          autoComplete="username"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          required
        />

        <label style={label} htmlFor="login-password">
          Password
        </label>
        <input
          id="login-password"
          style={input}
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
        />

        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: "-8px", marginBottom: "14px" }}>
          <Link
            href="/forgot-password"
            style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-secondary)", textDecoration: "underline" }}
          >
            Forgot password?
          </Link>
        </div>

        {error ? (
          <p role="alert" style={{ color: "var(--must-fix)", fontSize: "13px", marginBottom: "16px" }}>
            {error}
          </p>
        ) : null}

        <button
          type="submit"
          data-testid="login-submit"
          disabled={loading}
          aria-busy={loading}
          style={{
            width: "100%",
            padding: "12px",
            borderRadius: "var(--radius-sm)",
            border: "none",
            background: "linear-gradient(135deg, var(--accent-fill), var(--accent-purple))",
            color: "#fff",
            fontWeight: 700,
            fontSize: "14px",
            cursor: loading ? "progress" : "pointer",
            opacity: loading ? 0.7 : 1,
          }}
        >
          {loading ? "Signing in…" : "Sign in"}
        </button>

        <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "16px", textAlign: "center" }}>
          Accounts are Created by The Administrator.
        </p>
      </form>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div style={overlay} />}>
      <LoginForm />
    </Suspense>
  );
}
