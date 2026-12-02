/**
 * Mapping of a generic inbound webhook JSON payload to a ticket (documented in docs/guides/INBOUND_WEBHOOKS.md).
 *
 *   title         string   required when the call creates a ticket (aliases: subject, summary)
 *   description   string   (aliases: body, text, message)            defaults to the title
 *   priority      low | medium | high | critical (aliases: urgent -> critical, normal -> medium, p1..p4, 1..4)
 *   category      string
 *   status        open | in_progress | waiting | resolved | closed | cancelled   (updates only)
 *   external_id   string | number   idempotency key. The first call with an id creates the ticket, later calls with the
 *                                   same id update it (title/description/priority/category/status/tags) and never duplicate it.
 *   requester_email / requester_name   who the ticket is for (the external requester)
 *   tags          string[]
 *   custom_fields object   { "<custom field name>": value } - unknown names are ignored
 *   comment       string   appended as a comment (on update, or together with the create)
 */

export const VALID_PRIORITIES = ['low', 'medium', 'high', 'critical'];
export const VALID_STATUSES = ['open', 'in_progress', 'waiting', 'resolved', 'closed', 'cancelled'];

const PRIORITY_ALIASES = {
  low: 'low', minor: 'low', trivial: 'low', p4: 'low', 4: 'low',
  medium: 'medium', normal: 'medium', moderate: 'medium', p3: 'medium', 3: 'medium',
  high: 'high', major: 'high', important: 'high', p2: 'high', 2: 'high',
  critical: 'critical', urgent: 'critical', blocker: 'critical', emergency: 'critical', p1: 'critical', 1: 'critical'
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const first = (...values) => values.find((v) => v !== undefined && v !== null && v !== '');

function str(value, label, max, errors) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' && typeof value !== 'number') {
    errors.push(`${label} must be a string`);
    return undefined;
  }
  const s = String(value).trim();
  if (s.length > max) {
    errors.push(`${label} must be at most ${max} characters`);
    return undefined;
  }
  return s;
}

/** @returns {{ok: boolean, errors: string[], fields: object}} */
export function mapWebhookPayload(body) {
  const errors = [];
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, errors: ['body must be a JSON object'], fields: {} };
  }
  const fields = {};

  const title = str(first(body.title, body.subject, body.summary), 'title', 255, errors);
  if (title) fields.title = title.replace(/[\r\n]+/g, ' ');
  const description = str(first(body.description, body.body, body.text, body.message), 'description', 50_000, errors);
  if (description) fields.description = description;

  const rawPriority = first(body.priority);
  if (rawPriority !== undefined) {
    const key = String(rawPriority).trim().toLowerCase();
    const mapped = PRIORITY_ALIASES[key];
    if (mapped) fields.priority = mapped;
    else errors.push(`priority must be one of: ${VALID_PRIORITIES.join(', ')}`);
  }

  const category = str(body.category, 'category', 100, errors);
  if (category) fields.category = category;

  if (body.status !== undefined) {
    const status = String(body.status).trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (VALID_STATUSES.includes(status)) fields.status = status;
    else errors.push(`status must be one of: ${VALID_STATUSES.join(', ')}`);
  }

  const externalId = str(first(body.external_id, body.externalId), 'external_id', 255, errors);
  if (externalId) fields.external_id = externalId;

  const email = str(first(body.requester_email, body.requesterEmail), 'requester_email', 320, errors);
  if (email) {
    if (EMAIL_RE.test(email)) fields.requester_email = email.toLowerCase();
    else errors.push('requester_email is not a valid e-mail address');
  }
  const name = str(first(body.requester_name, body.requesterName), 'requester_name', 255, errors);
  if (name) fields.requester_name = name;

  if (body.tags !== undefined) {
    if (!Array.isArray(body.tags) || body.tags.length > 20 || body.tags.some((t) => typeof t !== 'string' || !t.trim() || t.length > 50)) {
      errors.push('tags must be an array of up to 20 non-empty strings (max 50 characters each)');
    } else {
      fields.tags = [...new Set(body.tags.map((t) => t.trim()))];
    }
  }

  if (body.custom_fields !== undefined) {
    if (!body.custom_fields || typeof body.custom_fields !== 'object' || Array.isArray(body.custom_fields)) {
      errors.push('custom_fields must be an object');
    } else if (Object.keys(body.custom_fields).length > 50) {
      errors.push('custom_fields may contain at most 50 entries');
    } else {
      fields.custom_fields = body.custom_fields;
    }
  }

  const comment = str(body.comment, 'comment', 50_000, errors);
  if (comment) fields.comment = comment;

  return { ok: errors.length === 0, errors, fields };
}
