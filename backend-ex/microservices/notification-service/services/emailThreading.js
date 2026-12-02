/**
 * Makes outbound ticket e-mails reply-able: the customer's "Reply" must land on the same ticket.
 *
 *   Subject     "[#TICK-123] <subject>"                       (what inbound parsing looks for first)
 *   Reply-To    the tenant's inbound address                  (only when e-mail-to-ticket is enabled for the tenant)
 *   References  <ft.TICK-123.<thread uuid>@domain>            stable per ticket: threads the conversation and maps replies
 *   In-Reply-To same value
 *   X-FlowTicket-Outbound / Auto-Submitted / X-Auto-Response-Suppress
 *               loop protection: our own mail is recognised if it ever comes back, and other auto-responders stay quiet.
 * See docs/guides/EMAIL_TO_TICKET.md.
 */

import { extractTicketRef, subjectWithTicketRef, threadRootMessageId, buildOutboundMessageId, messageIdDomain, inboundAddress, OUTBOUND_MARKER_HEADER } from '../../../shared/inbound-email.js';

/**
 * @returns {Promise<{subject: string, replyTo?: string, headers: object, messageId: string}|null>}
 *   null when the notification is not about a ticket id we can tag.
 */
export async function buildTicketThreading({ db, tenantId, ticketId, subject, env = process.env }) {
    if (!ticketId || !extractTicketRef(`[#${ticketId}]`)) return null;
    const id = String(ticketId).toUpperCase();

    let config = null;
    try {
        const result = await db.query(
            `SELECT config FROM inbound_channels WHERE tenant_id = $1 AND channel_type = 'email' AND is_active = true ORDER BY created_at LIMIT 1`,
            [tenantId]
        );
        config = result.rows[0]?.config || null;
    } catch (error) {
        // 42P01: migration 140 not applied yet. Threading by subject tag still works without a Reply-To.
        if (error.code !== '42P01') console.error(`Email threading: inbound channel lookup failed: ${error.message}`);
    }

    const domain = messageIdDomain(env);
    const root = `<${threadRootMessageId(tenantId, id, domain)}>`;
    const replyTo = config ? inboundAddress(config, env) : null;
    return {
        subject: subjectWithTicketRef(subject, id),
        ...(replyTo ? { replyTo } : {}),
        headers: {
            References: root,
            'In-Reply-To': root,
            [OUTBOUND_MARKER_HEADER]: '1',
            'Auto-Submitted': 'auto-generated',
            'X-Auto-Response-Suppress': 'OOF, AutoReply'
        },
        messageId: `<${buildOutboundMessageId(id, domain)}>`
    };
}
