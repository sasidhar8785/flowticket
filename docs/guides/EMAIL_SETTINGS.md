# Email settings per organization

Tenant admins choose how their organization's email is sent in **Settings > Email** (`/settings/email`). Customers and agents cannot see or change these settings (the API answers 403).

## What the admin sets

| Setting | Notes |
| --- | --- |
| Provider | **Your own mail server (SMTP)** or **SendGrid** |
| SMTP: server, port, security, user, password | Security is STARTTLS (port 587), TLS (port 465) or none. A password is never sent without encryption. Works with Microsoft 365, Google Workspace, Amazon SES, Mailgun, Postmark and any other server |
| SendGrid: API key | Needs the Mail Send permission. The sender address or domain must be verified in SendGrid |
| From name, From address | What people see in their inbox |
| Reply-to address | Optional. Mail that belongs to a ticket keeps its ticket reply address, so replies still reach the ticket |

Passwords and keys are stored encrypted for this organization and never shown again; the page only says one is saved. Changing the SMTP server or provider discards the saved secret (it must be entered again). **Remove my settings** goes back to the shared server.

**Send test email** sends a real message to the signed-in admin's own address through what is active and shows the real result or the server's error message. The last test result is remembered on the page.

## Which configuration sends

For mail that belongs to an organization, in this order:

1. **Using your server**: the organization's own settings.
2. **Using the shared server**: the operator's `SENDGRID_API_KEY` / `SMTP_*` settings.
3. **Not set up**: nothing is sent. The app keeps working: invitations and set-password mails show a link the admin can copy, and the page says email is not set up.

This applies to invitations, set-password links for accounts created by an admin, ticket notifications (created, assigned, comment, status change, resolved with the CSAT buttons), queued notification emails, SLA and quota alerts to admins, and the workflow actions that send email. Mail where the organization is not known yet, such as "forgot password" by email address, always uses the shared server. If an organization has its own settings and they fail (wrong password, server down), its mail is not rerouted through the shared server: the failure is reported and queued notifications are retried.

## Operator settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `INTEGRATION_ENCRYPTION_KEY` (or `SSO_ENCRYPTION_KEY`) | none | Required to store passwords and keys |
| `SENDGRID_API_KEY`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` | none | The shared server (fallback) |
| `EMAIL_ALLOW_PRIVATE_HOSTS` | `false` | Allow SMTP servers on private, loopback and link-local addresses (an internal relay), and a password without encryption on them. Never enable it on shared hosting |

Without the flag, SMTP hosts must be public: `localhost`, `*.local`, `*.internal`, private ranges and cloud metadata addresses are refused. A host name is resolved once, every address is checked, and the connection goes to the checked address (the certificate is verified against the name that was typed).

## Security notes

- Secrets are sealed with AES-256-GCM (`shared/secret-box.js`) with the tenant id as additional authenticated data (`email-secret:<tenant id>`).
- The tenant always comes from the signed-in token. Workflow actions pass the tenant of the run to the notification service with the service key.
- Delivery errors are redacted before they are returned or logged, and nothing logs a password or key.
- Settings changes are written to the audit log (`email_settings.updated`, `email_settings.removed`) with names and flags only.
- Routes: `GET/PUT/DELETE /api/email/settings`, `POST /api/email/settings/test` (6 per minute and user). All are admin level in `backend-ex/shared/service-permissions.cjs`. `GET /api/notification-channels/status`, `POST /api/email/verify` and `POST /api/email/test` now describe and check the organization's active configuration.
