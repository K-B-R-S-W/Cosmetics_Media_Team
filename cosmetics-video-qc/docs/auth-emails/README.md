# Supabase auth emails — Video Analyzer

These templates make the Supabase invitation and password-reset emails look like
the Cosmetics.lk CaptionDeck invite: warm beige page, 600 px white card, dark-brown
header, caramel action button and a plain text link for clients that block buttons.

There is **no public sign-up page**. Accounts exist only when an administrator adds
a team member in the Supabase dashboard. The emailed link lands on the app's
`/auth/confirm` page, where the person chooses their own password and is then
signed in and sent to the Analyzer.

## Files

| File | Supabase template | Subject |
| --- | --- | --- |
| `invite.html` | **Invite user** | `You've been invited to Cosmetics.lk Video Analyzer` |
| `recovery.html` | **Reset password** | `Reset your Video Analyzer password` |

Every link in both files is built from `{{ .SiteURL }}` and `{{ .TokenHash }}`:

```
{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite
{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery
```

Do **not** replace these with `{{ .ConfirmationURL }}`. `ConfirmationURL` points at
Supabase's own `/auth/v1/verify` endpoint, which signs the user in without asking
for a password and without the Cosmetics.lk page.

## Dashboard setup

1. Open the Supabase project used by the deployed app.
2. Go to **Authentication → Emails → Templates** (some versions label this
   **Email Templates**).
3. Select **Invite user**.
   - Subject: `You've been invited to Cosmetics.lk Video Analyzer`
   - Message body: paste the entire contents of `invite.html`.
   - Do not keep Supabase's default body around it.
4. Select **Reset password**.
   - Subject: `Reset your Video Analyzer password`
   - Message body: paste the entire contents of `recovery.html`.
5. Leave the other templates alone. "Confirm signup", "Magic link" and
   "Change email address" are not part of this app's flow.
6. Save both templates.

## URL configuration

Go to **Authentication → URL Configuration**.

- **Site URL**: the production origin of the deployed app (the Vercel project
  `cosmetics-media-team`), for example `https://<your-app-domain>`. `{{ .SiteURL }}`
  in the templates uses this value, so it must be the real app origin, with no
  trailing path.
- **Redirect URLs**: add the app origin and the confirm page, for example:
  - `https://<your-app-domain>/**`
  - `https://<your-app-domain>/auth/confirm`
  - `http://localhost:3000/**` for local dashboard testing
  - `http://127.0.0.1:3100/**` for the Playwright suite

The Google/Gmail and Supabase flows never receive a password or a token in a
redirect parameter: the app reads `token_hash` only from the `/auth/confirm` URL,
verifies it on submit, and immediately removes it from the address bar.

## SMTP settings checklist

Go to **Authentication → Project Settings → Auth → SMTP** (or **Emails → SMTP
Settings**, depending on the dashboard version).

- Enable **Custom SMTP**.
- Host: the SMTP host (for Gmail: `smtp.gmail.com`).
- Port: `465` with SSL, or `587` with STARTTLS. Use one, not both.
- Username: the full sender mailbox address.
- Password: the SMTP password or app password. For Gmail this must be a Google
  **App Password**, not the normal account password.
- Sender name: `Cosmetics.lk`.
- Sender email: the same mailbox as the username.
- Save, then send a test invitation to a real team address.

Never commit SMTP passwords, app passwords, API keys or service-role keys. They
belong only in the Supabase dashboard or the deployment's environment variables.

Recommended auth settings:

- **Authentication → Providers → Email → Minimum password length**: `10` (the app
  also enforces 10 characters, not the email address, not only digits, and the
  confirmation must match).
- Keep **Enable email confirmations** on for invited users.
- Raise the email rate limit if the team invites several people at once. The app
  shows a friendly "Too many requests" message, but only the dashboard can change
  the limit.

## Inviting a team member

1. **Authentication → Users → Invite user** (or **Add user → Send invitation**).
2. Enter the person's work email and send.
3. They receive the styled invite, click **Set your password**, choose a password
   on the app page, and land in the Analyzer signed in.
4. They can later use **Forgot password?** on `/login` or **Settings → Password**.

Never create a public sign-up page or share the anon key as a way to register.

## Manual test list

- Invite a new address; the email shows the brown header, white card, caramel
  button and the plain link, at desktop and at 375 px.
- The button and the text link both open `https://<app-domain>/auth/confirm?...`
  with `type=invite`.
- On the page, the URL no longer contains `token_hash` after it loads.
- A short password, an all-number password, the email address itself and a
  mismatched confirmation each show their own rule message.
- A valid password lands on `/analyzer` signed in; signing out and back in with
  the new password works, and a wrong password fails.
- Open the same invite link a second time: it shows "This link has expired or was
  already used" with **Request a new link**.
- Delete or alter `token_hash`, or change `type` to `magiclink`/`email_change`/
  `signup`: "This link is not valid", with no Supabase request.
- `/forgot-password`: the same neutral message for a known and an unknown address,
  and the rate-limit message after repeated sends.
- `curl -I https://<app-domain>/auth/confirm` shows
  `Referrer-Policy: no-referrer`.
- Check the email in Gmail dark mode: explicit backgrounds and text colours keep it
  readable, and the body never scrolls sideways at 375 px.
