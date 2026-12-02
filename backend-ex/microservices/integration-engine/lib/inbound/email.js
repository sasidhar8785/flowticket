/**
 * Inbound e-mail normalisation. Everything in here is pure (no I/O) so it can be unit tested with mock provider payloads.
 *
 * Providers (all POST one message per request):
 *   SendGrid Inbound Parse  multipart/form-data: headers, from, to, subject, text, html, dkim, SPF, attachments, attachment1..N
 *   Mailgun routes forward  multipart/form-data or urlencoded: sender, from, recipient, subject, body-plain, body-html,
 *                           message-headers (JSON [[name,value],...]), timestamp/token/signature, attachment-1..N
 *   Postmark inbound        application/json: FromFull, ToFull, Subject, MessageID, TextBody, HtmlBody, Headers[], Attachments[]
 *
 * Every normalizer returns the same shape:
 *   { provider, messageId, inReplyTo, references[], from:{email,name}, to:[email], subject, text, html,
 *     headers:{lowercased name -> value}, attachments:[{filename, contentType, content:Buffer, size}],
 *     auth:'pass'|'fail'|'unknown' }
 */

import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import { extractTicketRef, ticketRefTag, buildOutboundMessageId, ticketRefFromMessageIds } from '../../../../shared/inbound-email.js';

export { extractTicketRef, ticketRefTag, buildOutboundMessageId, ticketRefFromMessageIds };

export const MAX_BODY_CHARS = 50_000;
export const MAX_SUBJECT_CHARS = 200;

const EMAIL_RE = /[^\s<>"',;()[\]]+@[^\s<>"',;()[\]]+\.[A-Za-z0-9-]{2,}/;

// ---------------------------------------------------------------------------
// Header / address helpers
// ---------------------------------------------------------------------------

/** Parse an RFC 5322 header block (with folded continuation lines) into { lowercased-name: value }. */
export function parseRawHeaders(raw) {
  const headers = {};
  if (typeof raw !== 'string') return headers;
  const unfolded = raw.replace(/\r?\n[ \t]+/g, ' ');
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const name = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (!name || /\s/.test(name)) continue;
    // Keep the first occurrence of single-valued headers, join repeated ones (Received, References ...).
    headers[name] = name in headers ? `${headers[name]}\n${value}` : value;
  }
  return headers;
}

/** "Jane Doe <jane@example.com>" -> { email: 'jane@example.com', name: 'Jane Doe' } (email lowercased). */
export function parseAddress(value) {
  if (!value || typeof value !== 'string') return { email: '', name: '' };
  const lt = value.lastIndexOf('<');
  const gt = lt >= 0 ? value.indexOf('>', lt) : -1;
  if (lt >= 0 && gt > lt) {
    const email = (EMAIL_RE.exec(value.slice(lt + 1, gt)) || [''])[0].toLowerCase();
    if (email) return { email, name: value.slice(0, lt).trim().replace(/^"(.*)"$/, '$1').trim() };
  }
  const bare = EMAIL_RE.exec(value);
  return { email: bare ? bare[0].toLowerCase() : '', name: '' };
}

export function parseAddressList(value) {
  if (!value || typeof value !== 'string') return [];
  return value
    .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    .map((part) => parseAddress(part).email)
    .filter(Boolean);
}

/** Extract every <message-id> from a References / In-Reply-To header. */
export function parseMessageIds(value) {
  if (!value || typeof value !== 'string') return [];
  const ids = value.match(/<[^<>\s]+>/g) || [];
  return [...new Set(ids.map((id) => id.slice(1, -1)))];
}

function normalizeMessageId(value) {
  const ids = parseMessageIds(value);
  if (ids.length) return ids[0];
  return typeof value === 'string' && value.trim() ? value.trim().replace(/^<|>$/g, '') : '';
}

/** A stable id for messages that carry no Message-ID header, so retries still deduplicate. */
export function fallbackMessageId({ from, subject, date, text }) {
  const hash = crypto.createHash('sha256').update([from, subject, date, (text || '').slice(0, 2000)].join('\u0000')).digest('hex');
  return `generated-${hash.slice(0, 40)}@inbound.local`;
}

/**
 * Combine SPF / DKIM verdict strings into one: any explicit fail wins, otherwise any pass, otherwise unknown.
 * (Providers report these differently: "pass", "Pass", "{@example.com : pass}", "pass (google.com: ...)").
 */
function authFromValues(...values) {
  const joined = values.filter(Boolean).join(' ').toLowerCase();
  if (!joined) return 'unknown';
  if (/\b(fail|softfail|permerror)\b/.test(joined)) return 'fail';
  return /\bpass\b/.test(joined) ? 'pass' : 'unknown';
}

function fileToAttachment(file) {
  const content = file.buffer || (typeof file.content === 'string' ? Buffer.from(file.content, 'base64') : file.content);
  return {
    filename: String(file.originalname || file.filename || file.name || 'attachment').replace(/[\\/\0]/g, '_').slice(0, 200),
    contentType: String(file.mimetype || file.contentType || 'application/octet-stream').split(';')[0].trim().toLowerCase(),
    content,
    size: content ? content.length : 0
  };
}

// ---------------------------------------------------------------------------
// Provider normalizers
// ---------------------------------------------------------------------------

/** @param fields  multer text fields   @param files  multer files (req.files array) */
export function normalizeSendGrid(fields = {}, files = []) {
  const headers = parseRawHeaders(fields.headers);
  const from = parseAddress(fields.from || headers.from);
  let attachmentInfo = {};
  try {
    attachmentInfo = fields['attachment-info'] ? JSON.parse(fields['attachment-info']) : {};
  } catch {
    attachmentInfo = {};
  }
  // Inline images (Content-ID) are signature logos / pasted screenshots: keep them, they are attachments too.
  const attachments = files
    .filter((f) => /^attachment\d+$/.test(f.fieldname))
    .map((f) => {
      const info = attachmentInfo[f.fieldname] || {};
      return fileToAttachment({ ...f, originalname: info.filename || f.originalname, mimetype: info.type || f.mimetype });
    });
  const messageId = normalizeMessageId(headers['message-id']);
  return {
    provider: 'sendgrid',
    messageId,
    inReplyTo: parseMessageIds(headers['in-reply-to']),
    references: parseMessageIds(headers.references),
    from,
    to: parseAddressList(fields.to || headers.to),
    subject: String(fields.subject ?? headers.subject ?? ''),
    text: typeof fields.text === 'string' ? fields.text : '',
    html: typeof fields.html === 'string' ? fields.html : '',
    headers,
    attachments,
    auth: authFromValues(fields.SPF, fields.dkim)
  };
}

export function normalizeMailgun(fields = {}, files = []) {
  let headerPairs = [];
  try {
    const parsed = typeof fields['message-headers'] === 'string' ? JSON.parse(fields['message-headers']) : fields['message-headers'];
    if (Array.isArray(parsed)) headerPairs = parsed;
  } catch {
    headerPairs = [];
  }
  const headers = {};
  for (const [name, value] of headerPairs) {
    const key = String(name).toLowerCase();
    headers[key] = key in headers ? `${headers[key]}\n${value}` : String(value);
  }
  const from = parseAddress(fields.from || fields.From || fields.sender);
  const messageId = normalizeMessageId(fields['Message-Id'] || fields['message-id'] || headers['message-id']);
  return {
    provider: 'mailgun',
    messageId,
    inReplyTo: parseMessageIds(fields['In-Reply-To'] || headers['in-reply-to']),
    references: parseMessageIds(fields.References || headers.references),
    from,
    to: parseAddressList(fields.To || fields.recipient || headers.to),
    subject: String(fields.subject ?? fields.Subject ?? ''),
    text: typeof fields['body-plain'] === 'string' ? fields['body-plain'] : '',
    html: typeof fields['body-html'] === 'string' ? fields['body-html'] : '',
    headers,
    attachments: files.filter((f) => /^attachment-\d+$/.test(f.fieldname) || f.fieldname === 'attachment').map(fileToAttachment),
    auth: authFromValues(headers['x-mailgun-spf'], headers['x-mailgun-dkim-check-result'])
  };
}

export function normalizePostmark(body = {}) {
  const headers = {};
  for (const h of Array.isArray(body.Headers) ? body.Headers : []) {
    if (!h || typeof h.Name !== 'string') continue;
    const key = h.Name.toLowerCase();
    headers[key] = key in headers ? `${headers[key]}\n${h.Value}` : String(h.Value ?? '');
  }
  const fromFull = body.FromFull || {};
  const from = fromFull.Email ? { email: String(fromFull.Email).toLowerCase(), name: String(fromFull.Name || '') } : parseAddress(body.From);
  const toList = Array.isArray(body.ToFull) && body.ToFull.length ? body.ToFull.map((t) => String(t.Email || '').toLowerCase()).filter(Boolean) : parseAddressList(body.To);
  const messageId = normalizeMessageId(headers['message-id'] || body.MessageID);
  return {
    provider: 'postmark',
    messageId,
    inReplyTo: parseMessageIds(headers['in-reply-to']),
    references: parseMessageIds(headers.references),
    from,
    to: toList,
    subject: String(body.Subject ?? ''),
    text: typeof body.TextBody === 'string' ? body.TextBody : '',
    html: typeof body.HtmlBody === 'string' ? body.HtmlBody : '',
    headers,
    attachments: (Array.isArray(body.Attachments) ? body.Attachments : []).map((a) =>
      fileToAttachment({ name: a.Name, contentType: a.ContentType, content: typeof a.Content === 'string' ? a.Content : '' })
    ),
    auth: authFromValues(headers['received-spf'])
  };
}

// ---------------------------------------------------------------------------
// Ticket reference / threading
// ---------------------------------------------------------------------------

const TICKET_REF_RE = /\[#([A-Za-z][A-Za-z0-9]{1,9}-\d{1,9})\]/;

/** Strip reply/forward prefixes and the ticket tag, collapse whitespace, cap the length. */
export function cleanSubject(subject) {
  let s = String(subject || '').replace(/[\r\n\t]+/g, ' ');
  s = s.replace(TICKET_REF_RE, '');
  let previous;
  do {
    previous = s;
    s = s.replace(/^\s*((re|fw|fwd|aw|wg|sv|vs|antw|rv|enc|tr)(\[\d+\])?\s*:\s*)+/i, '');
  } while (s !== previous);
  s = s.replace(/\s{2,}/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!s) s = '(no subject)';
  return s.length > MAX_SUBJECT_CHARS ? `${s.slice(0, MAX_SUBJECT_CHARS - 1)}…` : s;
}

// ---------------------------------------------------------------------------
// Loop / spam protection
// ---------------------------------------------------------------------------

const AUTO_SUBJECT_RE = /^\s*(auto(matic)?(\s|-)?(reply|response)|out of (the )?office|abwesenheit|automatische antwort|réponse automatique|undeliverable|delivery (status )?notification|delivery failure|mail delivery (failed|subsystem)|returned mail|failure notice|vacation)/i;
const SYSTEM_SENDER_RE = /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounce[s]?|notifications?)(\+[^@]*)?@/i;

/**
 * Decide whether a message must NOT create or update a ticket.
 * @returns {{ignore: boolean, reason?: string}}
 */
export function classifyAutomatedMail(email, { ownAddresses = [], ownFromAddress = '' } = {}) {
  const h = email.headers || {};
  const sender = email.from?.email || '';

  if (!sender) return { ignore: true, reason: 'missing sender' };
  if (h['x-flowticket-outbound']) return { ignore: true, reason: 'our own outbound message (loop)' };
  const own = new Set([...ownAddresses, ownFromAddress].filter(Boolean).map((a) => a.toLowerCase()));
  if (own.has(sender)) return { ignore: true, reason: 'sent by our own address (loop)' };

  const autoSubmitted = String(h['auto-submitted'] || '').trim().toLowerCase();
  if (autoSubmitted && autoSubmitted !== 'no') return { ignore: true, reason: `auto-submitted: ${autoSubmitted}` };
  const precedence = String(h.precedence || '').trim().toLowerCase();
  if (['bulk', 'junk', 'list', 'auto_reply'].includes(precedence)) return { ignore: true, reason: `precedence: ${precedence}` };
  if (h['x-auto-response-suppress'] && /\b(all|oof|autoreply|dr)\b/i.test(h['x-auto-response-suppress'])) {
    return { ignore: true, reason: 'x-auto-response-suppress' };
  }
  if (h['x-autoreply'] || h['x-autorespond'] || h['list-id']) {
    return { ignore: true, reason: 'auto-reply or mailing list' };
  }
  if (/multipart\/report/i.test(h['content-type'] || '') && /delivery-status/i.test(h['content-type'] || '')) {
    return { ignore: true, reason: 'delivery status notification (bounce)' };
  }
  if (SYSTEM_SENDER_RE.test(sender)) return { ignore: true, reason: 'system / no-reply sender' };
  if (AUTO_SUBJECT_RE.test(email.subject || '')) return { ignore: true, reason: 'auto-reply subject' };
  if (h['return-path'] && /^<>?$/.test(h['return-path'].trim())) return { ignore: true, reason: 'null return-path (bounce)' };
  return { ignore: false };
}

// ---------------------------------------------------------------------------
// Body cleaning
// ---------------------------------------------------------------------------

const BLOCK_TAGS = 'p,div,section,article,header,footer,li,ul,ol,tr,table,h1,h2,h3,h4,h5,h6,blockquote,pre,hr';

/**
 * HTML -> plain text. Scripts, styles, forms and embeds are dropped, quoted text is kept (the quote stripper removes it
 * afterwards) and the result contains no markup at all, so it is safe to store and render as text.
 */
export function htmlToText(html) {
  if (!html || typeof html !== 'string') return '';
  const $ = cheerio.load(html.length > 1_000_000 ? html.slice(0, 1_000_000) : html, { scriptingEnabled: false });
  $('script,style,head,title,noscript,iframe,object,embed,form,svg,template,meta,link').remove();
  // Mark the start of well known quoted-reply containers so the text stripper can cut there.
  $('.gmail_quote, .gmail_extra, blockquote[type=cite], #divRplyFwdMsg, #appendonsend, .yahoo_quoted, #mail-editor-reference-message-container').each((_, el) => {
    $(el).before('\n\n-----Original Message-----\n');
  });
  $('br').replaceWith('\n');
  $('a[href]').each((_, el) => {
    const href = ($(el).attr('href') || '').trim();
    const text = $(el).text().trim();
    if (/^https?:\/\//i.test(href) && text && text !== href && !text.includes(href)) $(el).append(` (${href})`);
  });
  $(BLOCK_TAGS).each((_, el) => {
    $(el).prepend('\n').append('\n');
  });
  return normalizeWhitespace($.root().text());
}

function normalizeWhitespace(text) {
  return String(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/ /g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// "On Mon, 3 Mar 2025 at 10:00, Jane <jane@x.com> wrote:" (may wrap onto 2-3 lines) and international variants.
const WROTE_RE = /^(on|am|le|el|il|op|den|em)\b.{5,300}\b(wrote|schrieb|a écrit|escribió|ha scritto|schreef|skrev|escreveu)\s*:?\s*$/is;
const ORIGINAL_MESSAGE_RE = /^\s*(-{2,}|_{5,}|\*{3,})\s*(original message|forwarded message|ursprüngliche nachricht|message d'origine|mensaje original|messaggio originale|oorspronkelijk bericht)\s*(-{2,}|_{5,}|\*{3,})?\s*$/i;
const HEADER_BLOCK_RE = /^(from|von|de|da|van)\s*:\s*.+$/i;
const HEADER_FOLLOW_RE = /^(sent|date|datum|envoyé|enviado|inviato|to|an|à|para|a|cc|subject|betreff|objet|asunto|oggetto)\s*:/i;
const MOBILE_SIGNATURE_RE = /^(sent from my (iphone|ipad|android|mobile|blackberry|galaxy|samsung|windows phone|phone)|sent from (outlook|mail) for (ios|android|windows)|get outlook for (ios|android)|sent via the samsung|envoyé de mon (iphone|ipad)|von meinem (iphone|ipad|smartphone) gesendet)/i;

/**
 * Remove the quoted earlier conversation and the signature from a plain-text reply.
 * Never returns an empty string if the message had any content: when everything looks quoted the original is kept.
 */
export function stripQuotedReply(text) {
  const normalized = normalizeWhitespace(text);
  if (!normalized) return '';
  const lines = normalized.split('\n');

  let cut = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (ORIGINAL_MESSAGE_RE.test(line)) { cut = i; break; }
    if (trimmed === '--' && i > 0) { cut = i; break; } // RFC 3676 signature delimiter ("-- ")

    // "On ... wrote:" possibly wrapped over up to 3 lines
    if (/^(on|am|le|el|il|op|den|em)\b/i.test(trimmed)) {
      for (const take of [1, 2, 3]) {
        const candidate = lines.slice(i, i + take).join(' ').replace(/\s+/g, ' ').trim();
        if (WROTE_RE.test(candidate)) { cut = i; break; }
      }
      if (cut === i) break;
    }

    // Outlook style "From: x / Sent: y / To: z / Subject: w" block (optionally preceded by a rule line)
    if (HEADER_BLOCK_RE.test(trimmed) && HEADER_FOLLOW_RE.test((lines[i + 1] || '').trim())) {
      cut = i;
      while (cut > 0 && /^(_{5,}|-{5,}|\s*)$/.test(lines[cut - 1]) ) cut--;
      break;
    }

    if (MOBILE_SIGNATURE_RE.test(trimmed)) { cut = i; break; }

    // First line of a trailing run of "> quoted" lines (followed only by quotes / blanks until the end)
    if (/^>/.test(trimmed)) {
      const rest = lines.slice(i);
      if (rest.every((l) => /^>/.test(l.trim()) || l.trim() === '')) {
        cut = i;
        // an introducing "wrote:" line right above it
        let j = i - 1;
        while (j >= 0 && lines[j].trim() === '') j--;
        if (j >= 0 && /(wrote|schrieb|a écrit|escribió|ha scritto|schreef|skrev|escreveu)\s*:\s*$/i.test(lines[j].trim())) cut = j;
        break;
      }
    }
  }

  const kept = lines.slice(0, cut).join('\n').replace(/\s+$/, '').trim();
  return kept || normalized;
}

/** Full pipeline: text (preferred) or html -> plain text, quotes/signature removed, length capped. */
export function cleanEmailBody(email) {
  const raw = email.text && email.text.trim() ? email.text : htmlToText(email.html);
  let body = stripQuotedReply(raw);
  if (body.length > MAX_BODY_CHARS) body = `${body.slice(0, MAX_BODY_CHARS)}\n\n[message truncated]`;
  return body;
}
