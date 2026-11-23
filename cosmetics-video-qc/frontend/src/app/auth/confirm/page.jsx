"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import AuthShell from "@/app/components/AuthShell";
import PasswordField from "@/app/components/PasswordField";
import {
  authButton,
  authError,
  authMuted,
  authRules,
  authTextLink,
} from "@/app/components/authStyles";
import { getBrowserSupabase } from "@/lib/supabaseBrowser";
import { navigateHard } from "@/lib/loginNavigation";
import {
  AUTH_LINK_MESSAGES,
  confirmLinkFromSearch,
  confirmLinkHeading,
  confirmLinkIntro,
  passwordUpdateErrorMessage,
  stripTokenHashFromUrl,
  verifyLinkErrorMessage,
} from "@/lib/authLink";
import { passwordIssues, passwordRuleStates } from "@/lib/passwordPolicy";

const requestLinkStyle = {
  ...authButton,
  display: "block",
  textAlign: "center",
  textDecoration: "none",
  boxSizing: "border-box",
  marginTop: "6px",
};

function ConfirmForm({ link }) {
  const passwordRef = useRef(null);
  const confirmRef = useRef(null);
  const submittingRef = useRef(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [email, setEmail] = useState("");
  const [verified, setVerified] = useState(false);
  const [expired, setExpired] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const rules = passwordRuleStates({ password, confirm, email });
  const actionLabel = link.type === "invite" ? "Set password" : "Reset password";

  useEffect(() => {
    // Focus only. The token was already captured and removed from the address
    // bar for valid and invalid links alike before this form rendered.
    passwordRef.current?.focus();
  }, []);

  function fail(message, target = "password") {
    setError(message);
    if (target === "confirm") confirmRef.current?.focus();
    else passwordRef.current?.focus();
  }

  function failVerify(verifyError) {
    // A dead/used link gets the full "request a new link" state; a network
    // problem stays on the form so the same token can be retried.
    if (verifyLinkErrorMessage(verifyError) === AUTH_LINK_MESSAGES.network) {
      fail(AUTH_LINK_MESSAGES.network);
      return;
    }
    setExpired(true);
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (submittingRef.current) return;
    setError(null);

    const issues = passwordIssues({ password, confirm, email });
    if (issues.length) {
      fail(issues[0].message, issues[0].code === "mismatch" ? "confirm" : "password");
      return;
    }

    const supabase = getBrowserSupabase();
    if (!supabase) {
      fail("Password setup is not configured. Ask an administrator to set the Supabase keys.");
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    try {
      let accountEmail = email;
      if (!verified) {
        let result;
        try {
          result = await supabase.auth.verifyOtp({ token_hash: link.tokenHash, type: link.type });
        } catch (verifyError) {
          failVerify(verifyError);
          return;
        }
        if (result?.error) {
          failVerify(result.error);
          return;
        }
        accountEmail = result?.data?.user?.email || result?.data?.session?.user?.email || "";
        setEmail(accountEmail);
        setVerified(true);

        const afterVerify = passwordIssues({ password, confirm, email: accountEmail });
        if (afterVerify.length) {
          fail(afterVerify[0].message, afterVerify[0].code === "mismatch" ? "confirm" : "password");
          return;
        }
      }

      let update;
      try {
        update = await supabase.auth.updateUser({ password });
      } catch (updateError) {
        fail(passwordUpdateErrorMessage(updateError));
        return;
      }
      if (update?.error) {
        fail(passwordUpdateErrorMessage(update.error));
        return;
      }

      // No redirect target is read from the URL: success always lands in the
      // Analyzer, signed in with the session verifyOtp just created.
      navigateHard("/analyzer");
    } finally {
      setLoading(false);
      submittingRef.current = false;
    }
  }

  if (expired) {
    return (
      <AuthShell
        title={AUTH_LINK_MESSAGES.expired}
        subtitle={`Request a new link, ${AUTH_LINK_MESSAGES.adminInvite}.`}
      >
        <Link href="/forgot-password" style={requestLinkStyle}>
          Request a new link
        </Link>
        <p style={{ ...authMuted, marginTop: "16px", textAlign: "center" }}>
          <Link href="/login" style={authTextLink}>Back to sign in</Link>
        </p>
      </AuthShell>
    );
  }

  return (
    <AuthShell title={confirmLinkHeading(link.type)} subtitle={confirmLinkIntro(link.type)}>
      <form onSubmit={handleSubmit} noValidate>
        <PasswordField
          id="confirm-password"
          label="New password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          inputRef={passwordRef}
          describedBy="confirm-password-rules"
          disabled={loading}
        />
        <PasswordField
          id="confirm-password-repeat"
          label="Confirm password"
          value={confirm}
          onChange={(event) => setConfirm(event.target.value)}
          inputRef={confirmRef}
          describedBy="confirm-password-rules"
          disabled={loading}
        />

        <ul id="confirm-password-rules" style={authRules} aria-label="Password rules">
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

        <div aria-live="assertive" role="alert" data-testid="confirm-message">
          {error ? <p style={authError}>{error}</p> : null}
        </div>

        <button
          type="submit"
          data-testid="confirm-submit"
          disabled={loading}
          aria-busy={loading}
          style={{ ...authButton, cursor: loading ? "progress" : "pointer", opacity: loading ? 0.7 : 1 }}
        >
          {loading ? "Saving…" : actionLabel}
        </button>

        <p style={{ ...authMuted, marginTop: "16px", textAlign: "center" }}>
          This link can only be used once. Accounts are created by the administrator.
        </p>
      </form>
    </AuthShell>
  );
}

function ConfirmPageContent() {
  const searchParams = useSearchParams();
  const link = confirmLinkFromSearch(searchParams.toString());

  useEffect(() => {
    // Read the token once, then remove it from the address bar before anything
    // else. This runs for invalid links too, so a rejected type cannot leave a
    // token in the URL. Nothing is verified until the form is submitted.
    if (!window.location.search.includes("token_hash=")) return;
    window.history.replaceState(
      window.history.state,
      "",
      stripTokenHashFromUrl(window.location.href),
    );
  }, []);

  if (!link.valid) {
    return (
      <AuthShell
        title={AUTH_LINK_MESSAGES.invalid}
        subtitle="The link is missing its token, was already used, or is not an invitation or password reset link."
      >
        <Link href="/login" style={{ ...authTextLink, display: "block", textAlign: "center" }}>
          Back to sign in
        </Link>
      </AuthShell>
    );
  }

  return <ConfirmForm link={link} />;
}

export default function ConfirmPage() {
  return (
    <Suspense fallback={null}>
      <ConfirmPageContent />
    </Suspense>
  );
}
