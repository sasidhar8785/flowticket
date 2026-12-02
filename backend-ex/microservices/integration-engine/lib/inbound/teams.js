/**
 * Microsoft Teams "Outgoing webhook" entry: a team member writes `@FlowTicket <text>` in a channel and Teams POSTs the message
 * (a JSON "activity") to the URL the administrator gave it. No Azure bot registration is involved.
 *
 * Authentication, exactly as Microsoft documents it (Outgoing webhooks, "Validate the HMAC"):
 *   Authorization: HMAC <base64 of HMAC-SHA256(key, raw request body)>
 *   key = the "security token" Teams shows when the outgoing webhook is created, BASE64-DECODED.
 * The signature is checked over the raw bytes that arrived (not a re-serialised body) and compared in constant time.
 * On top of that a request whose activity timestamp is far from the server clock is refused (replay protection).
 *
 * Pure functions (no I/O); processor.js and routes.js do the rest.
 *
 * Out of scope on purpose: anything FlowTicket would have to start itself (proactive messages, adaptive cards, notifications
 * into Teams) needs a Bot Framework registration in Azure. The reply to the person who wrote the message is part of the
 * HTTP response and needs none.
 */

import crypto from 'node:crypto';
import { cleanText } from './form.js';

export const TEAMS_TOLERANCE_SECONDS = 300;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/** Validates the security token an admin pasted. Returns { token } (trimmed) or { error }. */
export function readSecurityToken(input) {
  if (typeof input !== 'string') return { error: 'Paste the security token that Teams showed you.' };
  const token = input.replace(/\s+/g, '');
  if (token.length < 16 || token.length > 512 || token.length % 4 !== 0 || !BASE64_RE.test(token)) {
    return { error: 'That does not look like a Teams security token. It is a long piece of text made of letters, digits, + and /, shown once when you create the outgoing webhook in Teams. Copy all of it.' };
  }
  if (Buffer.from(token, 'base64').length < 16) return { error: 'That security token is too short. Copy all of it from Teams.' };
  return { token };
}

/** "HMAC <signature>" for a body, as Teams would send it (used by the setup test and the unit tests only). */
export function signTeamsBody(rawBody, securityToken) {
  const key = Buffer.from(securityToken, 'base64');
  return `HMAC ${crypto.createHmac('sha256', key).update(Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8')).digest('base64')}`;
}

/** @returns {{ valid: boolean, reason?: string }} */
export function verifyTeamsHmac({ rawBody, authorization, securityToken }) {
  if (!securityToken) return { valid: false, reason: 'no security token is set for this channel' };
  const match = /^HMAC\s+([A-Za-z0-9+/]+={0,2})$/.exec(String(authorization || '').trim());
  if (!match) return { valid: false, reason: 'missing or malformed Authorization header (expected "HMAC <signature>")' };
  if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) return { valid: false, reason: 'empty request body' };
  const expected = signTeamsBody(rawBody, securityToken).slice(5);
  const a = Buffer.from(match[1]);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? { valid: true } : { valid: false, reason: 'signature does not match the security token' };
}

/** Is the activity's own timestamp close to now? Teams always sends one; a signed request without it is refused too. */
export function checkTeamsFreshness(activity, { now = Date.now(), toleranceSeconds = TEAMS_TOLERANCE_SECONDS } = {}) {
  const raw = activity && (activity.timestamp || activity.localTimestamp);
  const ms = typeof raw === 'string' ? Date.parse(raw) : Number.NaN;
  if (!Number.isFinite(ms)) return { fresh: false, reason: 'the message has no timestamp' };
  if (Math.abs(now - ms) > toleranceSeconds * 1000) return { fresh: false, reason: 'the message is older than 5 minutes (or the clock is wrong)' };
  return { fresh: true };
}

const ENTITIES = { '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'" };

/** Teams message text -> plain text: the @FlowTicket mention and any markup removed, line breaks kept. */
export function plainTeamsText(text) {
  if (typeof text !== 'string') return '';
  return cleanText(
    text
      .replace(/<at[^>]*>.*?<\/at>/gis, ' ')
      .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>/gi, '\n')
      .replace(/<[^>]{0,200}>/g, '')
      .replace(/&(?:nbsp|amp|lt|gt|quot|apos|#39);/g, (m) => ENTITIES[m])
      .replace(/ /g, ' ')
      .split('\n')
      .map((line) => line.trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n'),
    10_000
  );
}

const PRIORITY_FLAG = /^!(low|medium|high|critical|urgent)\b\s*/i;

/**
 * What FlowTicket needs from a Teams activity, or `{ ignored }` when there is nothing to do.
 * Title = first line (an optional leading `!high` / `!critical` / `!low` sets the priority), description = the rest.
 * The sender's e-mail is used only when Teams supplied one (`from.email` or `from.userPrincipalName`); the standard
 * outgoing-webhook payload carries the display name and the Azure AD object id, not an address.
 */
export function parseTeamsActivity(activity, rawBody = Buffer.alloc(0)) {
  if (!activity || typeof activity !== 'object' || Array.isArray(activity)) return { ignored: 'the request is not a Teams message' };
  if (activity.type !== undefined && activity.type !== 'message') return { ignored: `Teams sent a "${String(activity.type).slice(0, 40)}" event, not a message` };
  let text = plainTeamsText(activity.text);
  let priority = null;
  const flag = PRIORITY_FLAG.exec(text);
  if (flag) {
    priority = flag[1].toLowerCase() === 'urgent' ? 'critical' : flag[1].toLowerCase();
    text = text.slice(flag[0].length).trim();
  }
  const [first = '', ...rest] = text.split('\n');
  const title = first.trim().slice(0, 255);
  const description = rest.join('\n').trim();

  const from = activity.from && typeof activity.from === 'object' ? activity.from : {};
  const candidate = [from.email, from.userPrincipalName, from.upn].find((v) => typeof v === 'string' && EMAIL_RE.test(v.trim()));
  const data = activity.channelData && typeof activity.channelData === 'object' ? activity.channelData : {};
  const named = (v) => (v && typeof v === 'object' && typeof v.name === 'string' ? cleanText(v.name, 100) : '');
  return {
    title,
    description,
    priority,
    senderName: cleanText(from.name, 100) || null,
    senderEmail: candidate ? candidate.trim().toLowerCase() : null,
    senderId: typeof from.aadObjectId === 'string' && from.aadObjectId ? from.aadObjectId.slice(0, 64) : typeof from.id === 'string' ? from.id.slice(0, 120) : null,
    teamName: named(data.team),
    channelName: named(data.channel),
    messageId: typeof activity.id === 'string' && activity.id.trim()
      ? activity.id.trim().slice(0, 200)
      : `sha256-${crypto.createHash('sha256').update(rawBody).digest('hex').slice(0, 32)}`
  };
}

/** The JSON a Teams outgoing webhook answers with: a message that appears as a reply in the channel (Markdown subset). */
export function teamsMessage(text) {
  return { type: 'message', text };
}

const md = (s) => String(s).replace(/([\\`*_[\]<>~])/g, '\\$1');

/** Reply for a created ticket, with a link when the server knows the address of the app. */
export function ticketCreatedReply({ ticketId, title, appUrl = '' }) {
  const base = String(appUrl || '').replace(/\/+$/, '');
  const ref = base ? `[**${ticketId}**](${base}/tickets/${encodeURIComponent(ticketId)})` : `**${ticketId}**`;
  return teamsMessage(`Ticket ${ref} created: ${md(title)}`);
}

export const TEAMS_HELP = 'To open a ticket, write `@FlowTicket` followed by what you need. The first line becomes the title and the rest the description. Start with `!high` or `!critical` to set the urgency.';
