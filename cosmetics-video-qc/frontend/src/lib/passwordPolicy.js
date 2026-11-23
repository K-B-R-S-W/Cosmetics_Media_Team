/**
 * One password policy for every place a team member chooses a password:
 * the invite/recovery page and Settings > Password.
 *
 * Supabase enforces the project's own minimum length as well; this policy is
 * the app-side floor and the source of the messages shown to the user.
 */
export const MIN_PASSWORD_LENGTH = 10;

export const PASSWORD_MESSAGES = {
  tooShort: `Use at least ${MIN_PASSWORD_LENGTH} characters.`,
  sameAsEmail: "Choose a password that is not your email address.",
  digitsOnly: "Use more than just numbers.",
  mismatch: "The passwords do not match.",
  differentFromOld: "Choose a password that is different from your current one.",
};

function normalizeEmail(email) {
  return String(email ?? "").trim().toLowerCase();
}

/**
 * Live rule states for the checklist under the password fields.
 * When the email is not known yet (before the invite token is verified), the
 * email rule is treated as satisfied and re-checked as soon as it is known.
 */
export function passwordRuleStates({ password = "", confirm = "", email = "" } = {}) {
  const value = String(password ?? "");
  const repeated = String(confirm ?? "");
  const address = normalizeEmail(email);
  return [
    {
      id: "length",
      label: `At least ${MIN_PASSWORD_LENGTH} characters`,
      met: value.length >= MIN_PASSWORD_LENGTH,
    },
    {
      id: "not-email",
      label: "Not the same as your email",
      met: !address || value.trim().toLowerCase() !== address,
    },
    {
      id: "not-digits",
      label: "Not only numbers",
      met: value.length > 0 && !/^\d+$/.test(value),
    },
    {
      id: "match",
      label: "Both passwords match",
      met: value.length > 0 && value === repeated,
    },
  ];
}

/** Every failed rule, in the order the form reports them. */
export function passwordIssues({ password = "", confirm = "", email = "" } = {}) {
  const value = String(password ?? "");
  const repeated = String(confirm ?? "");
  const issues = [];
  if (value.length < MIN_PASSWORD_LENGTH) {
    issues.push({ code: "too_short", message: PASSWORD_MESSAGES.tooShort });
  }
  if (value.trim().toLowerCase() === normalizeEmail(email) && normalizeEmail(email)) {
    issues.push({ code: "same_as_email", message: PASSWORD_MESSAGES.sameAsEmail });
  }
  if (value.length > 0 && /^\d+$/.test(value)) {
    issues.push({ code: "digits_only", message: PASSWORD_MESSAGES.digitsOnly });
  }
  if (value !== repeated) {
    issues.push({ code: "mismatch", message: PASSWORD_MESSAGES.mismatch });
  }
  return issues;
}

export function passwordIsValid(options) {
  return passwordIssues(options).length === 0;
}

/** The message for the first failed rule, or null when the pair is valid. */
export function passwordErrorMessage(options) {
  return passwordIssues(options)[0]?.message ?? null;
}
