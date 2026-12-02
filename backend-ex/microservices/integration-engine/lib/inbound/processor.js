/**
 * Inbound pipeline: turns a verified, normalised message from a channel into a ticket / ticket comment.
 *
 * Provider-specific parsing and signature checks happen before (routes.js + email.js); everything here is transport
 * independent and gets its collaborators injected, so it is unit tested without HTTP or a database.
 *
 * Outcomes are plain objects { outcome, ... }:
 *   created | commented | updated   ticket work done
 *   duplicate                       already processed (provider retry / replayed webhook)
 *   ignored                         auto-reply, our own mail, empty message ... (no retry wanted)
 *   rejected                        blocked sender, rate limited
 *   failed                          permanent downstream refusal (no retry wanted)
 * A TicketClientError with retryable=true is re-thrown after the reservation is released so the provider retries.
 */

import crypto from 'node:crypto';
import { verifySlackSignature } from '../../../../shared/webhook-signature.js';
import { inboundAddress } from '../../../../shared/inbound-email.js';
import {
  classifyAutomatedMail, cleanEmailBody, cleanSubject, extractTicketRef, ticketRefFromMessageIds, fallbackMessageId, parseAddress
} from './email.js';
import { VALID_PRIORITIES } from './webhook-mapping.js';
import { getPreset, verifySender } from './presets.js';
import { formatFormDescription } from './form.js';
import { TEAMS_HELP, checkTeamsFreshness, parseTeamsActivity, teamsMessage, ticketCreatedReply, verifyTeamsHmac } from './teams.js';
import { TicketClientError } from './ticket-client.js';

const DEFAULT_MAX_PER_SENDER_PER_HOUR = 30;
const DEFAULT_WEBHOOK_PER_MINUTE = 120;
const DEFAULT_TEAMS_PER_MINUTE = 30;
const DEFAULT_TEAMS_PER_SENDER_PER_HOUR = 60;
const MAX_ATTACHMENTS = 10;

/** Tickets pushed through the pipeline by a "Send test" button are labelled so nobody mistakes them for real work. */
export const TEST_TAG = 'test';
const markTest = (title, tags) => ({ title: `[Test] ${title}`.slice(0, 255), tags: [...new Set([...(tags || []), TEST_TAG])] });

export function createInboundProcessor({ store, ticketClient, env = process.env, now = () => Date.now(), confirmSubscription = null }) {
  // -------------------------------------------------------------------------------------------------------------
  // E-mail
  // -------------------------------------------------------------------------------------------------------------
  async function processEmail({ channel, email, test = false }) {
    const tenantId = channel.tenant_id;
    const cfg = channel.config || {};
    const sender = email.from?.email || '';
    const messageId = email.messageId || fallbackMessageId({ from: sender, subject: email.subject, date: '', text: email.text || email.html });
    const key = { tenantId, source: 'email', messageId };

    const fresh = await store.reserveMessage({ ...key, channelId: channel.id, sender: sender || null });
    if (!fresh) return { outcome: 'duplicate', messageId };

    const finish = async (outcome, status, extra = {}) => {
      await store.finishMessage({ ...key, status, ticketId: extra.ticketId, commentId: extra.commentId, reason: extra.reason });
      await store.touchChannel(channel.id);
      return { outcome, messageId, ...extra };
    };

    try {
      const own = classifyAutomatedMail(email, {
        ownAddresses: [inboundAddress(cfg, env)],
        ownFromAddress: parseAddress(env.EMAIL_FROM || '').email
      });
      if (own.ignore) return await finish('ignored', 'ignored', { reason: own.reason });

      const domain = sender.split('@')[1] || '';
      if ((cfg.blocked_senders || []).some((b) => String(b).toLowerCase() === sender || String(b).toLowerCase() === `@${domain}`)) {
        return await finish('rejected', 'rejected', { reason: 'sender is blocked for this channel' });
      }
      if (cfg.allowed_sender_domains?.length && !cfg.allowed_sender_domains.map((d) => String(d).toLowerCase()).includes(domain)) {
        return await finish('rejected', 'rejected', { reason: 'sender domain is not allowed for this channel' });
      }

      const limit = Number(cfg.max_per_sender_per_hour) || Number(env.INBOUND_MAX_PER_SENDER_PER_HOUR) || DEFAULT_MAX_PER_SENDER_PER_HOUR;
      if ((await store.countRecent({ tenantId, sender, seconds: 3600 })) > limit) {
        return await finish('rejected', 'rejected', { reason: `rate limit: more than ${limit} messages per hour from this sender` });
      }

      const body = cleanEmailBody(email);
      const attachments = (email.attachments || []).filter((a) => a.content && a.size > 0);
      if (!body && attachments.length === 0) return await finish('ignored', 'ignored', { reason: 'empty message' });

      // Which ticket (if any) does this message belong to?
      const threadIds = [...email.inReplyTo, ...email.references];
      let ticketRef = extractTicketRef(email.subject) || ticketRefFromMessageIds(threadIds);
      if (!ticketRef) ticketRef = await store.findTicketByMessageIds(tenantId, threadIds);

      const lookup = await ticketClient.lookup({ tenantId, email: sender, ticketId: ticketRef || undefined });
      // A tenant member's mail only acts "as" that user when the provider vouched for the sender (SPF/DKIM pass);
      // otherwise it is treated like any external sender, so a forged From: cannot post as an agent.
      const verified = email.auth === 'pass';
      const member = verified ? lookup?.member || null : null;

      if (ticketRef && lookup?.ticket?.canComment) {
        const content = formatComment(body, { email, member, verified, hasAttachments: attachments.length > 0 });
        const result = await ticketClient.addComment(ticketRef, {
          tenantId,
          content,
          author: { userId: member?.userId || null, email: sender, name: email.from.name || null },
          source: 'email',
          reopen: !member
        });
        const skipped = await storeAttachments({ tenantId, userId: result.authorUserId, ticketId: ticketRef, attachments, cfg });
        if (skipped.length) await noteSkipped({ tenantId, ticketId: ticketRef, userId: result.authorUserId, skipped });
        return await finish('commented', 'processed', { ticketId: ticketRef, commentId: result.comment?.id ?? null });
      }

      const description = body || '(no message text; see attachments)';
      const result = await ticketClient.upsertTicket({
        tenantId,
        createdBy: member?.userId || cfg.default_creator_id || null,
        ...(test ? markTest(cleanSubject(email.subject)) : { title: cleanSubject(email.subject) }),
        description: formatNewTicketDescription(description, { email, member }),
        category: cfg.default_category || 'Email',
        priority: VALID_PRIORITIES.includes(cfg.default_priority) ? cfg.default_priority : 'medium',
        source: 'email',
        requester: { email: sender, name: email.from.name || null },
        external: { source: 'email', id: messageId.slice(0, 255) }
      });
      const skipped = await storeAttachments({ tenantId, userId: result.ticket.created_by, ticketId: result.ticket.id, attachments, cfg });
      if (skipped.length) await noteSkipped({ tenantId, ticketId: result.ticket.id, userId: result.ticket.created_by, skipped });
      return await finish('created', 'processed', { ticketId: result.ticket.id });
    } catch (error) {
      return handleFailure(error, { channel, key, source: 'email' });
    }
  }

  async function storeAttachments({ tenantId, userId, ticketId, attachments }) {
    if (!attachments.length) return [];
    const limited = attachments.slice(0, MAX_ATTACHMENTS);
    const { skipped } = await ticketClient.uploadAttachments({ tenantId, userId, ticketId, attachments: limited });
    const overflow = attachments.slice(MAX_ATTACHMENTS).map((a) => ({ filename: a.filename, reason: `more than ${MAX_ATTACHMENTS} attachments` }));
    return [...skipped, ...overflow];
  }

  async function noteSkipped({ tenantId, ticketId, userId, skipped, origin = 'e-mail', source = 'email' }) {
    const list = skipped.map((s) => `- ${s.filename}: ${s.reason}`).join('\n');
    try {
      await ticketClient.addComment(ticketId, {
        tenantId,
        content: `${skipped.length} attachment(s) from the ${origin} could not be stored:\n${list}`,
        author: { userId: userId || null, email: null, name: source === 'form' ? 'Web request form' : 'Inbound e-mail' },
        source,
        reopen: false
      });
    } catch (error) {
      console.error(`inbound: could not record skipped attachments on ${ticketId}: ${error.message}`);
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Generic webhook
  // -------------------------------------------------------------------------------------------------------------
  async function processWebhook({ channel, secrets, rawBody, headers, test = false }) {
    const tenantId = channel.tenant_id;
    const cfg = channel.config || {};
    const preset = getPreset(cfg.preset);

    const verification = verifySender({
      preset,
      rawBody,
      headers,
      secret: secrets.secret,
      toleranceSeconds: Number(env.INBOUND_WEBHOOK_TOLERANCE_SECONDS) || 300,
      now: now()
    });
    if (!verification.valid) return { outcome: 'unauthorized', reason: verification.reason };

    const perMinute = Number(env.INBOUND_WEBHOOK_PER_MINUTE) || DEFAULT_WEBHOOK_PER_MINUTE;
    if ((await store.countRecent({ tenantId, channelId: channel.id, seconds: 60 })) >= perMinute) {
      return { outcome: 'rate_limited', reason: `more than ${perMinute} requests per minute` };
    }

    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return { outcome: 'invalid', errors: ['body is not valid JSON'] };
    }
    const mapped = preset.transform(payload, headers);
    if (mapped.errors?.length) return { outcome: 'invalid', errors: mapped.errors };
    const items = mapped.items || [];

    // The ledger refuses an exact replay (same signature / same body inside a minute) without doing the work twice.
    const key = { tenantId, source: 'webhook', messageId: verification.messageId };
    if (!(await store.reserveMessage({ ...key, channelId: channel.id, sender: `webhook:${channel.name}` }))) {
      return { outcome: 'duplicate' };
    }

    if (mapped.action === 'subscribe') {
      // AWS SNS: confirm the subscription once, through the SSRF guard, only to a verified SNS host (presets.js).
      try {
        if (!confirmSubscription) throw new Error('subscription confirmation is not available');
        await confirmSubscription(mapped.url);
        await store.finishMessage({ ...key, status: 'processed', reason: 'SNS subscription confirmed' });
        await store.touchChannel(channel.id);
        return { outcome: 'confirmed', reason: 'SNS subscription confirmed' };
      } catch (error) {
        await store.finishMessage({ ...key, status: 'failed', reason: `SNS subscription not confirmed: ${error.message}` }).catch(() => {});
        await store.touchChannel(channel.id, { error: `SNS subscription not confirmed: ${error.message}` });
        return { outcome: 'failed', reason: 'The SNS subscription could not be confirmed', code: 'SUBSCRIPTION_FAILED' };
      }
    }
    if (!items.length) {
      await store.finishMessage({ ...key, status: 'ignored', reason: mapped.ignored || 'nothing to do' });
      await store.touchChannel(channel.id);
      return { outcome: 'ignored', reason: mapped.ignored || 'nothing to do' };
    }

    try {
      const results = [];
      for (const item of items) {
        // A test message is its own ticket every time: never merged into (or resolving) a real alert's ticket.
        let f = test ? { ...item, external_id: item.external_id ? `${item.external_id}:test:${crypto.randomBytes(4).toString('hex')}` : undefined, createIfMissing: true, onExisting: 'update', status: undefined } : item;
        // "Resolved" / "closed" style messages only move an existing ticket along; they never rewrite its title, text, priority or tags.
        if (f.createIfMissing === false) f = { ...f, title: undefined, description: undefined, priority: undefined, category: undefined, tags: undefined };
        if (!f.title && !f.external_id) {
          results.push({ action: 'ignored', ticketId: null, externalId: null });
          continue;
        }
        const baseTitle = f.title;
        const marked = test && baseTitle ? markTest(baseTitle, f.tags) : { title: baseTitle, tags: f.tags };
        const result = await ticketClient.upsertTicket({
          tenantId,
          createdBy: cfg.default_creator_id || null,
          title: marked.title,
          description: f.description || f.title,
          category: f.category || cfg.default_category || preset.defaultCategory || 'Integration',
          priority: f.priority || (VALID_PRIORITIES.includes(cfg.default_priority) ? cfg.default_priority : 'medium'),
          explicit: { priority: Boolean(f.priority), category: Boolean(f.category), description: Boolean(f.description) },
          status: f.status,
          tags: marked.tags,
          custom_fields: f.custom_fields,
          comment: f.comment,
          existingComment: f.existingComment,
          onExisting: f.onExisting,
          createIfMissing: f.createIfMissing,
          source: 'webhook',
          requester: f.requester_email || f.requester_name ? { email: f.requester_email || null, name: f.requester_name || null } : null,
          external: f.external_id ? { source: `webhook:${channel.id}`, id: f.external_id } : null
        });
        results.push({ action: result.action, ticketId: result.ticket?.id || null, externalId: f.external_id || null });
      }
      const first = results.find((r) => r.ticketId) || results[0];
      const outcome = results.some((r) => r.action === 'created') ? 'created' : results.some((r) => r.action === 'updated') ? 'updated' : 'ignored';
      await store.finishMessage({ ...key, status: outcome === 'ignored' ? 'ignored' : 'processed', ticketId: first?.ticketId || null, reason: outcome === 'ignored' ? 'nothing changed' : null });
      await store.touchChannel(channel.id);
      return { outcome, action: first?.action, ticketId: first?.ticketId || null, externalId: first?.externalId || null, results: preset.id === 'generic' || preset.id === 'simple' ? undefined : results };
    } catch (error) {
      return handleFailure(error, { channel, key, source: 'webhook' });
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Slack slash command
  // -------------------------------------------------------------------------------------------------------------
  async function processSlack({ channel, rawBody, headers, test = false }) {
    const tenantId = channel.tenant_id;
    const cfg = channel.config || {};

    const creds = await store.loadSlackCredentials(tenantId);
    if (!creds?.signing_secret) {
      return { outcome: 'not_configured', reason: 'Connect Slack with a signing secret under Settings > Integrations first' };
    }
    const verification = verifySlackSignature({
      rawBody,
      signature: headers['x-slack-signature'],
      timestamp: headers['x-slack-request-timestamp'],
      signingSecret: creds.signing_secret,
      now: now()
    });
    if (!verification.valid) return { outcome: 'unauthorized', reason: verification.reason };

    const form = Object.fromEntries(new URLSearchParams(rawBody));
    const parsed = parseSlackText(form.text);
    if (!parsed.title) return { outcome: 'help' };

    const messageId = `${form.team_id || 'team'}:${form.trigger_id || crypto.createHash('sha256').update(rawBody).digest('hex').slice(0, 24)}`;
    const key = { tenantId, source: 'slack', messageId };
    if (!(await store.reserveMessage({ ...key, channelId: channel.id, sender: `slack:${form.user_id || 'unknown'}` }))) {
      return { outcome: 'duplicate' };
    }
    try {
      const byline = `Created from Slack by @${form.user_name || 'unknown'}${form.channel_name ? ` in #${form.channel_name}` : ''}`;
      const result = await ticketClient.upsertTicket({
        tenantId,
        createdBy: cfg.default_creator_id || null,
        ...(test ? markTest(parsed.title) : { title: parsed.title }),
        description: parsed.description ? `${parsed.description}\n\n${byline}` : byline,
        category: cfg.default_category || 'Slack',
        priority: parsed.priority || (VALID_PRIORITIES.includes(cfg.default_priority) ? cfg.default_priority : 'medium'),
        source: 'slack',
        requester: { email: null, name: form.user_name ? `@${form.user_name}` : null },
        external: { source: 'slack', id: messageId }
      });
      await store.finishMessage({ ...key, status: 'processed', ticketId: result.ticket.id });
      await store.touchChannel(channel.id);
      return { outcome: 'created', ticketId: result.ticket.id, title: parsed.title };
    } catch (error) {
      return handleFailure(error, { channel, key, source: 'slack' });
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Microsoft Teams outgoing webhook
  // -------------------------------------------------------------------------------------------------------------
  /**
   * `rawBody` is the Buffer exactly as received: Teams signs the bytes. Outcomes carry the JSON `reply` for Teams:
   *   unauthorized  not signed with this channel's security token (or stale)  -> HTTP 401
   *   everything else is answered 200 with a message Teams shows in the channel.
   */
  async function processTeams({ channel, secrets, rawBody, headers, test = false }) {
    const tenantId = channel.tenant_id;
    const cfg = channel.config || {};

    const verification = verifyTeamsHmac({ rawBody, authorization: headers.authorization, securityToken: secrets.security_token });
    if (!verification.valid) {
      await store.touchChannel(channel.id, { error: `A request was rejected: ${verification.reason}. Check that the security token pasted here is the one Teams showed.` });
      return { outcome: 'unauthorized', reason: verification.reason };
    }
    let activity;
    try {
      activity = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return { outcome: 'invalid', reply: teamsMessage('FlowTicket could not read that message.') };
    }
    const fresh = checkTeamsFreshness(activity, { now: now(), toleranceSeconds: Number(env.INBOUND_TEAMS_TOLERANCE_SECONDS) || undefined });
    if (!fresh.fresh) {
      await store.touchChannel(channel.id, { error: `A request was rejected: ${fresh.reason}.` });
      return { outcome: 'unauthorized', reason: fresh.reason };
    }

    const parsed = parseTeamsActivity(activity, rawBody);
    if (parsed.ignored) return { outcome: 'ignored', reason: parsed.ignored, reply: teamsMessage('FlowTicket only reacts to messages. ' + TEAMS_HELP) };
    if (!parsed.title) return { outcome: 'help', reply: teamsMessage(TEAMS_HELP) };

    const perMinute = Number(env.INBOUND_TEAMS_PER_MINUTE) || DEFAULT_TEAMS_PER_MINUTE;
    if ((await store.countRecent({ tenantId, channelId: channel.id, seconds: 60 })) >= perMinute) {
      return { outcome: 'rate_limited', reason: `more than ${perMinute} messages per minute`, reply: teamsMessage('FlowTicket is receiving a lot of messages from this channel right now. Please wait a minute and try again.') };
    }
    const senderKey = `teams:${parsed.senderId || parsed.senderName || 'unknown'}`;
    const perSender = Number(env.INBOUND_TEAMS_PER_SENDER_PER_HOUR) || DEFAULT_TEAMS_PER_SENDER_PER_HOUR;
    if ((await store.countRecent({ tenantId, sender: senderKey, seconds: 3600 })) >= perSender) {
      return { outcome: 'rate_limited', reason: `more than ${perSender} messages per hour from this person`, reply: teamsMessage(`You have opened a lot of tickets in the last hour. Please try again a little later.`) };
    }

    const key = { tenantId, source: 'teams', messageId: parsed.messageId };
    if (!(await store.reserveMessage({ ...key, channelId: channel.id, sender: senderKey }))) {
      // Teams retries a request it thinks failed: answer with the same ticket instead of creating another one.
      const existing = await store.findTicketForMessage(tenantId, 'teams', parsed.messageId).catch(() => null);
      return {
        outcome: 'duplicate',
        ticketId: existing || null,
        reply: existing ? ticketCreatedReply({ ticketId: existing, title: parsed.title, appUrl: env.FRONTEND_URL || env.APP_URL }) : teamsMessage('That message is already being handled.')
      };
    }
    try {
      const where = [parsed.teamName && `team ${parsed.teamName}`, parsed.channelName && `channel ${parsed.channelName}`].filter(Boolean).join(', ');
      const byline = `Created from Microsoft Teams by ${parsed.senderName || 'a team member'}${parsed.senderEmail ? ` <${parsed.senderEmail}>` : ''}${where ? ` (${where})` : ''}`;
      const marked = test ? markTest(parsed.title, ['teams']) : { title: parsed.title, tags: ['teams'] };
      const result = await ticketClient.upsertTicket({
        tenantId,
        createdBy: cfg.default_creator_id || null,
        title: marked.title,
        description: parsed.description ? `${parsed.description}\n\n${byline}` : byline,
        category: cfg.default_category || 'Teams',
        priority: parsed.priority || (VALID_PRIORITIES.includes(cfg.default_priority) ? cfg.default_priority : 'medium'),
        tags: marked.tags,
        source: 'teams',
        requester: { email: parsed.senderEmail, name: parsed.senderName },
        external: { source: `teams:${channel.id}`, id: parsed.messageId.slice(0, 255) }
      });
      await store.finishMessage({ ...key, status: 'processed', ticketId: result.ticket.id });
      await store.touchChannel(channel.id);
      return { outcome: 'created', ticketId: result.ticket.id, title: marked.title, reply: ticketCreatedReply({ ticketId: result.ticket.id, title: marked.title, appUrl: env.FRONTEND_URL || env.APP_URL }) };
    } catch (error) {
      const handled = await handleFailure(error, { channel, key, source: 'teams' });
      return { ...handled, reply: teamsMessage(handled.code === 'LIMIT_REACHED' ? 'Your organization cannot take new tickets right now.' : 'The ticket could not be created. Please try again.') };
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Public web form
  // -------------------------------------------------------------------------------------------------------------
  /**
   * `values` come from form.js validateSubmission(); the route has already verified origin, session and honeypot.
   * `session` is the verified nonce: it is both the ledger id and the ticket's external id, so a double submit returns
   * the same ticket instead of a second one.
   */
  async function processForm({ channel, values, session, clientHash, test = false, attachments = [] }) {
    const tenantId = channel.tenant_id;
    const cfg = channel.config || {};
    const key = { tenantId, source: 'form', messageId: session };
    const attachmentBytes = attachments.reduce((sum, a) => sum + a.size, 0);
    if (!(await store.reserveMessage({ ...key, channelId: channel.id, sender: values.email, clientHash, attachmentBytes, attachmentFiles: attachments.length }))) {
      const existing = await store.findTicketForMessage(tenantId, 'form', session).catch(() => null);
      return { outcome: 'duplicate', ticketId: existing || null };
    }
    try {
      const marked = test ? markTest(values.subject, ['web-form']) : { title: values.subject, tags: ['web-form'] };
      const result = await ticketClient.upsertTicket({
        tenantId,
        createdBy: cfg.default_creator_id || null,
        title: marked.title,
        description: formatFormDescription(values),
        category: values.category || cfg.default_category || 'Web form',
        priority: values.priority || (VALID_PRIORITIES.includes(cfg.default_priority) ? cfg.default_priority : 'medium'),
        tags: marked.tags,
        custom_fields: Object.keys(values.customFields || {}).length ? values.customFields : undefined,
        source: 'form',
        requester: { email: values.email, name: values.name || null },
        external: { source: `form:${channel.id}`, id: session }
      });
      // Files are written only now that the ticket exists: a refused or failed submission leaves nothing in storage.
      const attached = attachments.length ? await storeFormAttachments({ tenantId, ticket: result.ticket, attachments }) : { stored: 0, skipped: [] };
      await store.finishMessage({ ...key, status: 'processed', ticketId: result.ticket.id });
      await store.touchChannel(channel.id);
      return { outcome: 'created', ticketId: result.ticket.id, attachments: attached };
    } catch (error) {
      return handleFailure(error, { channel, key, source: 'form' });
    }
  }

  /** Hands the inspected files to files-service (which applies the upload policy again). Never throws: the ticket already exists. */
  async function storeFormAttachments({ tenantId, ticket, attachments }) {
    let skipped = [];
    let stored = 0;
    try {
      const outcome = await ticketClient.uploadAttachments({
        tenantId,
        userId: ticket.created_by,
        ticketId: ticket.id,
        attachments: attachments.map((a) => ({ filename: a.name, contentType: a.mime, content: a.buffer, size: a.size }))
      });
      stored = outcome.uploaded.length;
      skipped = outcome.skipped.map((s) => ({ filename: s.filename, reason: plainAttachmentReason(s.reason) }));
    } catch (error) {
      console.error(`inbound form: attachments of ${ticket.id} could not be stored: ${error.message}`);
      skipped = attachments.map((a) => ({ filename: a.name, reason: 'The file could not be saved.' }));
    }
    if (skipped.length) await noteSkipped({ tenantId, ticketId: ticket.id, userId: ticket.created_by, skipped, origin: 'web request form', source: 'form' });
    return { stored, skipped: skipped.map((s) => ({ name: s.filename, reason: s.reason })) };
  }

  /** A honeypot hit: recorded for the activity list, answered like a success, no ticket. */
  async function recordIgnoredForm({ channel, session, clientHash, reason }) {
    const key = { tenantId: channel.tenant_id, source: 'form', messageId: session };
    if (await store.reserveMessage({ ...key, channelId: channel.id, sender: 'form:visitor', clientHash })) {
      await store.finishMessage({ ...key, status: 'ignored', reason });
    }
  }

  async function handleFailure(error, { channel, key }) {
    if (error instanceof TicketClientError && error.retryable) {
      await store.releaseMessage(key).catch(() => {});
      await store.touchChannel(channel.id, { error: error.message });
      throw error;
    }
    const reason = error instanceof TicketClientError ? `${error.code}: ${error.message}` : error.message;
    console.error(`inbound ${key.source}: processing failed for tenant ${key.tenantId}: ${reason}`);
    await store.finishMessage({ ...key, status: 'failed', reason }).catch(() => {});
    await store.touchChannel(channel.id, { error: reason });
    if (!(error instanceof TicketClientError)) throw error; // unexpected bug: let the provider retry, the route logs it
    return { outcome: 'failed', reason: error.message, code: error.code };
  }

  return { processEmail, processWebhook, processSlack, processTeams, processForm, recordIgnoredForm };
}

// ---------------------------------------------------------------------------------------------------------------
// Formatting helpers (exported for tests)
// ---------------------------------------------------------------------------------------------------------------

/** What a visitor may read about a file that could not be saved after the ticket was accepted (no internal detail). */
export function plainAttachmentReason(reason) {
  const text = String(reason || '');
  if (/storage limit|not enough storage|storage is full/i.test(text)) return 'There is no room for attachments right now.';
  if (/virus|infected|malware|scan/i.test(text)) return 'The file did not pass the safety check.';
  if (/isn't supported|aren't supported|content|empty|larger|too large|supported|looks like|can't be attached|name contains/i.test(text)) return text.slice(0, 200);
  return 'The file could not be saved.';
}

export function parseSlackText(text) {
  let rest = String(text || '').trim();
  let priority = null;
  const flag = /^!(low|medium|high|critical|urgent)\b\s*/i.exec(rest);
  if (flag) {
    priority = flag[1].toLowerCase() === 'urgent' ? 'critical' : flag[1].toLowerCase();
    rest = rest.slice(flag[0].length);
  }
  const [title, ...descParts] = rest.split('|');
  return { title: title.trim().slice(0, 255), description: descParts.join('|').trim(), priority };
}

function senderLabel(email) {
  const { name, email: address } = email.from;
  return name ? `${name} <${address}>` : address;
}

export function formatComment(body, { email, member, verified, hasAttachments }) {
  const text = body || (hasAttachments ? '(attachment only)' : '');
  if (member) return text;
  return `Email from ${senderLabel(email)}${verified ? '' : ' (sender not verified)'}\n\n${text}`;
}

export function formatNewTicketDescription(body, { email, member }) {
  if (member) return body;
  return `${body}\n\n---\nRequested by e-mail from ${senderLabel(email)}`;
}
