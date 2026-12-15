# Supabase sign-in emails (sign-up, password reset, magic link, email change)

Supabase sends these emails itself, so the code cannot change them. They use the same layout as every other Claritiy customer email. The owner pastes them in once:

1. Supabase dashboard → your project → **Authentication → Emails → Templates**.
2. For each template below, set the **Subject**, switch the body to **Source**, and replace the whole body with the file's contents.

| Supabase template | File | Subject |
|---|---|---|
| Confirm signup | `confirm-signup.html` | Confirm your email for Claritiy Voice |
| Reset password | `reset-password.html` | Reset your Claritiy Voice password |
| Magic link | `magic-link.html` | Your Claritiy Voice sign-in link |
| Change email address | `change-email.html` | Confirm your new email address for Claritiy Voice |

3. **Authentication → Emails → SMTP settings**: turn on custom SMTP and use Resend (host `smtp.resend.com`, port `465`, user `resend`, password = a Resend API key, sender `notifications@claritiy.com`, name `Claritiy Voice`). Without custom SMTP, Supabase sends from its own address, with a low hourly limit, and these emails often land in spam.
4. Send yourself a test: sign up with a new address and use "Forgot password".

To add the legal name, address or GSTIN to these footers, or after a company rename, rebuild them:

```
cd server
npm run build
EMAIL_BRAND="Claritiy Voice" EMAIL_LEGAL_NAME="..." EMAIL_ADDRESS="..." EMAIL_GSTIN="..." npm run email:supabase-templates
```

Then paste them in again. The `{{ .ConfirmationURL }}`, `{{ .Email }}` and `{{ .NewEmail }}` markers are Supabase's own and must stay as they are.
