# Email to ticket

Customers write to one address. Every new message becomes a ticket, every reply becomes a comment on that ticket, and
outgoing ticket e-mails are set up so a plain "Reply" lands on the right ticket again.

```
customer ──mail──▶ your mail provider ──HTTPS POST──▶ gateway /api/inbound/email/<provider>/<token>
                   (SendGrid / Mailgun / Postmark)          └─▶ integration-engine ─▶ ticket-service (+ files-service)
```

Nothing here needs an IMAP/POP mailbox: the provider receives the mail on a domain you point at it and forwards each
message to a per-tenant URL.

## Server setup (once)

| Variable | Where | Purpose |
| --- | --- | --- |
| `INTEGRATION_ENCRYPTION_KEY` | integration-engine | Encrypts channel secrets. Required. |
| `SERVICE_KEY` (>= 32 chars) | integration-engine, ticket-service, files-service | The integration engine creates tickets and stores attachments through them. Required. |
| `INBOUND_EMAIL_DOMAIN` | integration-engine, notification-service | Domain whose `MX` points at your provider, e.g. `support.example.com`. Each tenant gets `in-<random>@support.example.com`. |
| `PUBLIC_API_URL` | integration-engine | Public base URL of the gateway used in the displayed receiver URLs. Optional (the UI falls back to the API URL it already uses). |
| `SENDGRID_API_KEY` or `SMTP_*`, `EMAIL_FROM` | notification-service | Outgoing mail. |
| `INBOUND_MAX_PER_SENDER_PER_HOUR` | integration-engine | Default 30. Per-channel override in the UI. |

Apply migration `140_inbound_channels.sql` (`npm run migrate`).

## Per-tenant setup

Settings > Integrations > **Inbound** > Email > **Turn on email to ticket** (tenant admins). The page shows

* the **inbound address** customers reply to,
* one **URL per provider**, each containing a secret token (treat it like a password; **Create new URLs** rotates it and the old URLs stop working immediately),
* the setup steps below, **Check setup** and **Send test ticket**, and the recent activity of the channel.

### SendGrid Inbound Parse

1. `MX` record of your receiving domain -> `mx.sendgrid.net`.
2. SendGrid > Settings > Inbound Parse > *Add Host & URL*; destination URL = the SendGrid URL from the page.
3. Keep **POST the raw, full MIME message** off (the parsed multipart format is expected).

SendGrid does not sign Inbound Parse requests, so the secret URL token is the credential.

### Mailgun routes

1. `MX` records of the receiving domain -> Mailgun.
2. Receiving > Create route: *Match recipient* = the inbound address, action *Forward* = the Mailgun URL from the page.
3. Paste Mailgun's **HTTP webhook signing key** into the Mailgun tab and save. Requests are verified with
   `HMAC-SHA256(signing key, timestamp + token)` and a 15 minute timestamp window; **without a key every request is rejected**.

### Postmark inbound

1. `MX` record -> `inbound.postmarkapp.com`.
2. Server > Inbound stream > Settings > Inbound webhook = the Postmark URL from the page.

Postmark does not sign inbound webhooks, so the secret URL token is the credential.

### Your own address (optional)

If customers should write to `support@yourcompany.com`, forward that mailbox to the provider address and enter it as
*Your own support address*. It then replaces the generated address in the Reply-To of outgoing mail.

## What happens to a message

1. **Authenticity**: Mailgun signature, otherwise the URL token. The tenant is always derived from the token.
2. **Dedupe**: by `Message-ID` (a stable hash when there is none). Provider retries never create a second ticket.
3. **Ignored** (answered `200`, recorded in the activity list, never retried): `Auto-Submitted` other than `no`,
   `Precedence: bulk|junk|list|auto_reply`, `X-Auto-Response-Suppress`, mailing lists, bounces / delivery reports,
   null return path, no-reply / mailer-daemon senders, out-of-office subjects, mail from the channel's own address and
   mail carrying our own `X-FlowTicket-Outbound` header (loop protection).
4. **Rejected**: blocked sender, sender domain not in the optional allow-list, or more than the per-sender hourly limit.
5. **Cleaning**: plain text preferred, otherwise HTML is converted to text (scripts, styles, markup, tracking pixels dropped;
   links kept as `text (url)`). Quoted replies (`On ... wrote:`, Outlook header blocks, `> quotes`, Gmail/Outlook quote
   containers), `-- ` signatures and "Sent from my iPhone" lines are removed. If everything looks quoted the original is kept.
   Bodies are capped at 50,000 characters; titles at 200.
6. **Threading**, in this order: `[#TICK-123]` in the subject; our thread Message-ID in `References`/`In-Reply-To`; a Message-ID
   of an earlier message of that ticket. A reply is added as a **comment** only if the sender may comment: the ticket's
   requester, creator or assignee, staff of the tenant (admin/agent), or someone who already took part. A stranger who merely
   quotes a ticket number gets a **new ticket** instead.
7. **New ticket**: title = cleaned subject, description = cleaned body plus a footer naming the sender, category/priority from the
   channel settings (defaults `Email` / `medium`). Normal ticket side effects run (numbering, plan limit, notifications, board card,
   realtime event).
8. **Attachments** are stored through files-service and appear on the ticket. Files the storage layer refuses (type, size, quota) are
   listed in a comment on the ticket instead of failing the message. Up to 10 attachments per message.
9. A reply from the requester re-opens a `resolved` or `waiting` ticket.

### Who is the requester?

Most senders are not users of the tenant, and the schema needs a user for `created_by`. So:

* a sender whose address belongs to an **active member of the tenant** is the creator / comment author, **but only when the provider reports
  SPF or DKIM `pass`**. A forged `From:` of an agent is treated as an external sender;
* everyone else is stored on the ticket as `requester_email` / `requester_name` (new columns), the ticket is owned by the channel's
  default creator (the admin who turned the channel on) and external comments are recorded under the ticket's creator with an
  `Email from Name <address>` first line and `author_email` / `author_name` set on the comment.
  No accounts are created for outsiders, so nobody gains a login by e-mailing support.

## Outgoing ticket e-mails

Ticket notifications sent by the notification service get

* subject `[#TICK-123] ...`,
* `Reply-To` = the tenant's inbound address (when e-mail-to-ticket is on),
* `References` / `In-Reply-To` = a stable per-ticket Message-ID (`ft.TICK-123.<uuid>@domain`) so mail clients group them and replies map back,
* `X-FlowTicket-Outbound`, `Auto-Submitted: auto-generated`, `X-Auto-Response-Suppress` (loop protection),
* with SMTP, the Message-ID itself is set to that scheme (SendGrid assigns its own).

## Troubleshooting

* **Nothing arrives**: *Check setup* in the UI; confirm the `MX` record and that the provider route/host points at the displayed URL. The
  activity list shows every message that reached us and why it was ignored or rejected.
* **401 from the Mailgun URL**: signing key missing or wrong.
* **404**: the URL was rotated or the channel removed.
* **Replies create new tickets**: the sender is a stranger to the ticket, or the subject tag and headers were stripped and the message
  is not a reply to anything we sent.
