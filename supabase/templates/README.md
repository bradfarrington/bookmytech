# Supabase Auth email templates

Pasted by hand into the hosted project's Auth → Emails → Templates. The files
here are the source of truth; keep the dashboard in step with them.

| File | Template | Subject |
| --- | --- | --- |
| `reset-password.html` | Reset Password | Set a new Book My Tech password |

Only the two apps' password resets (`resetPasswordForEmail`) use Supabase's
mailer. The website sends its own reset, invites and email-change mails through
Resend (`emails/registry.ts`). The reset template is generated from the website's
`password_reset` template so the two look the same; keep `{{ .ConfirmationURL }}`
as the button link. Don't put comments in the HTML: anything Supabase can't
parse makes it fall back to its default email.
