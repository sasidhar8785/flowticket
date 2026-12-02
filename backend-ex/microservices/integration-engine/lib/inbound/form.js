/**
 * Public "Submit a request" forms (channel type `form`): configuration, the form session, origin rules and validation of a
 * submission. Pure functions (no I/O) so they are unit tested without HTTP or a database; routes.js and processor.js do the I/O.
 *
 * Abuse protection of a public form, in the order a request meets it:
 *   1. the URL token (192 bit) selects the tenant and form; unknown token -> generic 404
 *   2. a browser that sends an Origin must come from the app itself or an origin the tenant admin listed (otherwise 403)
 *   3. a signed, single-use form session (issued when the form is loaded, valid 2 seconds .. 12 hours): blind POSTs and
 *      double submits do not work, and the session id is the idempotency key of the ticket
 *   4. a honeypot field humans never see; bots that fill it get a normal-looking answer and no ticket
 *   5. per visitor (hashed IP) and per form hourly limits
 *   6. strict field validation and length caps
 *   7. attachments (only when the admin switched them on for this form): the same upload policy as the rest of the app (allow-list,
 *      content sniffing, size and count limits), never larger than the global limits, hourly byte and file caps per visitor and
 *      per form, and the files are stored only after the ticket has been accepted (processor.js)
 */

import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const uploadPolicy = createRequire(import.meta.url)('../../../../shared/upload-policy.cjs');

export const FORM_LIMITS = Object.freeze({ title: 200, intro: 1000, label: 80, success: 500, categories: 20, customFields: 10, subject: 200, description: 10_000, name: 100, email: 254, customValue: 1000 });
export const DEFAULT_MAX_PER_IP_PER_HOUR = 10;
export const DEFAULT_MAX_PER_HOUR = 120;
export const SESSION_MIN_SECONDS = 2;

const MB = 1024 * 1024;
/** Attachment defaults of a form that has them switched on. Everything is capped by the global upload policy as well. */
export const ATTACHMENT_DEFAULTS = Object.freeze({ maxFiles: 3, maxFileMb: 5, visitorMbPerHour: 20, visitorFilesPerHour: 10, formMbPerHour: 500, formFilesPerHour: 200 });
export const ATTACHMENT_CAP_KEYS = Object.freeze(['visitorMbPerHour', 'visitorFilesPerHour', 'formMbPerHour', 'formFilesPerHour']);
const positiveInt = (value, fallback) => (Number.isInteger(value) && value >= 1 ? value : fallback);
export const SESSION_MAX_SECONDS = 12 * 3600;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_PRIORITIES = ['low', 'medium', 'high', 'critical'];

// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
/** Plain text only: control characters removed, line breaks normalised, trimmed. */
export const cleanText = (value, max) => (typeof value === 'string' ? value.replace(/\r\n?/g, '\n').replace(CONTROL_RE, '').trim().slice(0, max) : '');

export const DEFAULT_FORM = Object.freeze({
  title: 'Submit a request',
  intro: 'Tell us what you need and our team will take a look.',
  submitLabel: 'Send request',
  successMessage: 'Thank you. Our team will review your request and get in touch using the details you gave.',
  askName: true,
  allowAttachments: false,
  askPriority: false,
  askCategory: false,
  categories: [],
  customFields: []
});

/** Stored form settings with defaults applied (what the public page and the admin UI read). */
export function normalizeFormConfig(form) {
  const f = form && typeof form === 'object' ? form : {};
  return {
    title: cleanText(f.title, FORM_LIMITS.title) || DEFAULT_FORM.title,
    intro: typeof f.intro === 'string' ? cleanText(f.intro, FORM_LIMITS.intro) : DEFAULT_FORM.intro,
    submitLabel: cleanText(f.submitLabel, FORM_LIMITS.label) || DEFAULT_FORM.submitLabel,
    successMessage: cleanText(f.successMessage, FORM_LIMITS.success) || DEFAULT_FORM.successMessage,
    askName: f.askName !== false,
    allowAttachments: f.allowAttachments === true,
    attachmentMaxFiles: positiveInt(f.attachmentMaxFiles, ATTACHMENT_DEFAULTS.maxFiles),
    attachmentMaxFileMb: positiveInt(f.attachmentMaxFileMb, ATTACHMENT_DEFAULTS.maxFileMb),
    askPriority: f.askPriority === true,
    askCategory: f.askCategory === true && Array.isArray(f.categories) && f.categories.length > 0,
    categories: Array.isArray(f.categories) ? f.categories.filter((c) => typeof c === 'string' && c.trim()).slice(0, FORM_LIMITS.categories) : [],
    customFields: Array.isArray(f.customFields)
      ? f.customFields.filter((c) => c && typeof c.name === 'string').slice(0, FORM_LIMITS.customFields).map((c) => ({ name: c.name, label: c.label || c.name, required: c.required === true }))
      : []
  };
}

/** Validates the admin's input for the editable form settings. Returns { form, errors } (form only has the keys sent). */
export function readFormConfigInput(input, { limits = uploadPolicy.resolveLimits() } = {}) {
  const errors = [];
  const form = {};
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { form, errors: ['form must be an object'] };
  const text = (key, max, { allowEmpty = false } = {}) => {
    if (input[key] === undefined) return;
    if (typeof input[key] !== 'string' || input[key].trim().length > max || (!allowEmpty && !input[key].trim())) errors.push(`form.${key} must be text of at most ${max} characters`);
    else form[key] = cleanText(input[key], max);
  };
  text('title', FORM_LIMITS.title);
  text('intro', FORM_LIMITS.intro, { allowEmpty: true });
  text('submitLabel', FORM_LIMITS.label);
  text('successMessage', FORM_LIMITS.success);
  for (const key of ['askName', 'askPriority', 'askCategory', 'allowAttachments']) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== 'boolean') errors.push(`form.${key} must be true or false`);
    else form[key] = input[key];
  }
  if (input.attachmentMaxFiles !== undefined) {
    if (!Number.isInteger(input.attachmentMaxFiles) || input.attachmentMaxFiles < 1 || input.attachmentMaxFiles > limits.maxFiles) errors.push(`form.attachmentMaxFiles must be a whole number from 1 to ${limits.maxFiles} (the limit of this server)`);
    else form.attachmentMaxFiles = input.attachmentMaxFiles;
  }
  if (input.attachmentMaxFileMb !== undefined) {
    const maxMb = Math.max(1, Math.floor(limits.maxFileBytes / MB));
    if (!Number.isInteger(input.attachmentMaxFileMb) || input.attachmentMaxFileMb < 1 || input.attachmentMaxFileMb > maxMb) errors.push(`form.attachmentMaxFileMb must be a whole number of megabytes from 1 to ${maxMb} (the limit of this server)`);
    else form.attachmentMaxFileMb = input.attachmentMaxFileMb;
  }
  if (input.categories !== undefined) {
    const list = Array.isArray(input.categories) ? input.categories.map((c) => cleanText(String(c), 100)).filter(Boolean) : null;
    if (!list || list.length > FORM_LIMITS.categories) errors.push(`form.categories must be a list of up to ${FORM_LIMITS.categories} names`);
    else form.categories = [...new Set(list)];
  }
  if (input.customFields !== undefined) {
    const list = Array.isArray(input.customFields) ? input.customFields : null;
    if (!list || list.length > FORM_LIMITS.customFields) errors.push(`form.customFields must be a list of up to ${FORM_LIMITS.customFields} fields`);
    else if (list.some((c) => !c || typeof c.name !== 'string' || !c.name.trim() || c.name.length > 255)) errors.push('form.customFields entries need the name of a custom field');
    else form.customFields = list.map((c) => ({ name: c.name.trim(), label: cleanText(String(c.label || c.name), FORM_LIMITS.label), required: c.required === true }));
  }
  if (form.askCategory === true && (form.categories ? form.categories.length === 0 : false)) errors.push('Add at least one category, or turn off "Let the sender choose a category"');
  return { form, errors };
}

// ---------------------------------------------------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------------------------------------------------

/** Validates the hourly caps an admin typed (channel level). Returns { caps, errors }; caps only has the keys sent. */
export function readAttachmentCaps(input) {
  const caps = {};
  const errors = [];
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { caps, errors: ['attachmentCaps must be an object'] };
  for (const key of ATTACHMENT_CAP_KEYS) {
    if (input[key] === undefined) continue;
    const n = input[key];
    if (!Number.isInteger(n) || n < 1 || n > 1_000_000) errors.push(`attachmentCaps.${key} must be a whole number from 1 to 1,000,000`);
    else caps[key] = n;
  }
  return { caps, errors };
}

/** The attachment caps of a channel with defaults applied (what the admin UI shows). */
export function normalizeAttachmentCaps(config) {
  const stored = config?.attachment_caps && typeof config.attachment_caps === 'object' ? config.attachment_caps : {};
  return Object.fromEntries(ATTACHMENT_CAP_KEYS.map((k) => [k, positiveInt(stored[k], ATTACHMENT_DEFAULTS[k])]));
}

/**
 * Effective attachment rules of one form: its own settings, never larger than the global upload policy (`limits`,
 * shared/upload-policy.cjs resolveLimits). `requestBytes` is the most one submission can carry.
 */
export function attachmentSettings(form, channelConfig = {}, limits = uploadPolicy.resolveLimits()) {
  const f = normalizeFormConfig(form);
  const caps = normalizeAttachmentCaps(channelConfig);
  const maxFiles = Math.max(1, Math.min(f.attachmentMaxFiles, limits.maxFiles));
  const maxFileBytes = Math.max(1024, Math.min(f.attachmentMaxFileMb * MB, limits.maxFileBytes));
  return {
    enabled: f.allowAttachments,
    maxFiles,
    maxFileBytes,
    requestBytes: Math.min(limits.maxRequestBytes, maxFiles * maxFileBytes),
    visitorBytes: caps.visitorMbPerHour * MB,
    visitorFiles: caps.visitorFilesPerHour,
    formBytes: caps.formMbPerHour * MB,
    formFiles: caps.formFilesPerHour,
  };
}

/** What the public page may know: whether files are accepted and the rules it should check before sending. */
export function publicAttachmentInfo(settings, limits = uploadPolicy.resolveLimits()) {
  if (!settings.enabled) return { enabled: false };
  const described = uploadPolicy.describePolicy(limits);
  return { enabled: true, maxFiles: settings.maxFiles, maxFileBytes: settings.maxFileBytes, extensions: described.extensions, accept: described.accept, summary: described.summary };
}

/** Plain-language reason, or null, when `count` files / `bytes` bytes would go past an hourly cap. `used` = { bytes, files }. */
export function attachmentCapProblem({ used, add, settings, scope }) {
  const bytesCap = scope === 'visitor' ? settings.visitorBytes : settings.formBytes;
  const filesCap = scope === 'visitor' ? settings.visitorFiles : settings.formFiles;
  if (used.files + add.files > filesCap || used.bytes + add.bytes > bytesCap) {
    return scope === 'visitor'
      ? 'You have attached a lot of files in the last hour. Please send your request without attachments, or try again a little later.'
      : 'This form is receiving a lot of attachments right now. Please send your request without attachments, or try again in a few minutes.';
  }
  return null;
}

/**
 * multipart/form-data fields to the same shape as the JSON submission. Only text fields are read; `custom_fields` arrives as a
 * JSON string (a form post has no nested objects).
 */
export function answersFromFields(fields) {
  const body = {};
  for (const [key, value] of Object.entries(fields || {})) if (typeof value === 'string') body[key] = value;
  if (typeof body.custom_fields === 'string') {
    try {
      const parsed = JSON.parse(body.custom_fields);
      body.custom_fields = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      body.custom_fields = {};
    }
  }
  return body;
}

/**
 * Inspects every uploaded file with the app's upload policy (type allow-list, content sniffing, size, images, archives) and an
 * optional virus scan. Nothing is stored here. Returns { files: [{ name, mime, buffer, size }], problems: [{ index, name, message }] }.
 */
export async function inspectAttachments(files, settings, { limits = uploadPolicy.resolveLimits(), scan = null } = {}) {
  const accepted = [];
  const problems = [];
  let index = 0;
  for (const file of files || []) {
    const name = uploadPolicy.sanitizeDisplayName(file.originalname);
    const inspected = uploadPolicy.inspectUpload({ originalName: file.originalname, buffer: file.buffer }, { limits, maxBytes: settings.maxFileBytes });
    if (!inspected.ok) problems.push({ index, name, message: inspected.message });
    else {
      const scanned = scan ? await scan(inspected.buffer, inspected.name) : { ok: true };
      if (!scanned.ok) problems.push({ index, name, message: scanned.message || 'The file could not be checked.' });
      else accepted.push({ name: inspected.name, mime: inspected.mime, buffer: inspected.buffer, size: inspected.size });
    }
    index += 1;
  }
  return { files: accepted, problems };
}

// ---------------------------------------------------------------------------------------------------------------------
// Origins
// ---------------------------------------------------------------------------------------------------------------------

/** "https://Intranet.Example.com/path" -> "https://intranet.example.com"; null when it is not an http(s) origin. */
export function normalizeOrigin(value) {
  try {
    const u = new URL(String(value).trim());
    if (!['http:', 'https:'].includes(u.protocol) || !u.hostname) return null;
    return `${u.protocol}//${u.host}`.toLowerCase();
  } catch {
    return null;
  }
}

/** Validates the admin's list. Returns { origins, errors }. `*` is refused on purpose: list the sites that embed the form. */
export function readAllowedOrigins(input) {
  if (!Array.isArray(input)) return { origins: [], errors: ['allowedOrigins must be a list of website addresses'] };
  if (input.length > 20) return { origins: [], errors: ['allowedOrigins may list at most 20 websites'] };
  const origins = [];
  const errors = [];
  for (const raw of input) {
    const o = normalizeOrigin(raw);
    if (!o) errors.push(`"${String(raw).slice(0, 80)}" is not a website address such as https://intranet.example.com`);
    else if (!origins.includes(o)) origins.push(o);
  }
  return { origins, errors };
}

/** May a browser page from `origin` use this form? No Origin header (curl, servers, same-origin GET) is always fine. */
export function originAllowed(origin, allowedOrigins = [], { firstParty = false } = {}) {
  if (!origin) return true;
  if (firstParty) return true;
  const o = normalizeOrigin(origin);
  return Boolean(o) && allowedOrigins.map((a) => String(a).toLowerCase()).includes(o);
}

// ---------------------------------------------------------------------------------------------------------------------
// Form session: v1.<nonce>.<issued at, seconds>.<hmac>
// ---------------------------------------------------------------------------------------------------------------------

const sessionKey = (channelId, secret) => crypto.createHash('sha256').update(`form-session:${secret}:${channelId}`).digest();

export function issueSession({ channelId, secret, now = Date.now() }) {
  const nonce = crypto.randomBytes(12).toString('base64url');
  const issued = Math.floor(now / 1000);
  const mac = crypto.createHmac('sha256', sessionKey(channelId, secret)).update(`${nonce}.${issued}`).digest('base64url');
  return `v1.${nonce}.${issued}.${mac}`;
}

/** @returns {{valid: boolean, nonce?: string, reason?: string}} */
export function checkSession({ session, channelId, secret, now = Date.now(), minSeconds = SESSION_MIN_SECONDS, maxSeconds = SESSION_MAX_SECONDS }) {
  const parts = typeof session === 'string' ? session.split('.') : [];
  if (parts.length !== 4 || parts[0] !== 'v1') return { valid: false, reason: 'Please reload the form and try again.' };
  const [, nonce, issuedText, mac] = parts;
  const issued = Number(issuedText);
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(nonce) || !Number.isInteger(issued)) return { valid: false, reason: 'Please reload the form and try again.' };
  const expected = crypto.createHmac('sha256', sessionKey(channelId, secret)).update(`${nonce}.${issued}`).digest('base64url');
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { valid: false, reason: 'Please reload the form and try again.' };
  const age = now / 1000 - issued;
  if (age < minSeconds) return { valid: false, reason: 'That was very quick. Please check your answers and send again.', tooFast: true };
  if (age > maxSeconds) return { valid: false, reason: 'This form was open for too long. Please reload it and try again.' };
  return { valid: true, nonce };
}

// ---------------------------------------------------------------------------------------------------------------------
// Submission
// ---------------------------------------------------------------------------------------------------------------------

/**
 * @param body        parsed JSON of the visitor's submission
 * @param form        normalizeFormConfig() result
 * @param definitions custom field definitions of the tenant that the form uses: [{ name, field_type, options, required }]
 * @returns {{ok: boolean, errors: Record<string,string>, values?: object}}
 */
export function validateSubmission(body, form, definitions = []) {
  const errors = {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, errors: { form: 'The request could not be read.' } };

  const subject = cleanText(body.subject, FORM_LIMITS.subject + 1);
  if (subject.length < 3) errors.subject = 'Please give your request a short title (at least 3 characters).';
  else if (subject.length > FORM_LIMITS.subject) errors.subject = `Please keep the title under ${FORM_LIMITS.subject} characters.`;

  const description = cleanText(body.description, FORM_LIMITS.description + 1);
  if (description.length < 5) errors.description = 'Please describe what you need (at least a few words).';
  else if (description.length > FORM_LIMITS.description) errors.description = `Please keep the description under ${FORM_LIMITS.description.toLocaleString('en')} characters.`;

  const email = cleanText(body.email, FORM_LIMITS.email + 1).toLowerCase();
  if (!email) errors.email = 'Please enter your e-mail address so we can reach you.';
  else if (email.length > FORM_LIMITS.email || !EMAIL_RE.test(email)) errors.email = 'That e-mail address does not look right.';

  const name = cleanText(body.name, FORM_LIMITS.name + 1);
  if (form.askName && !name) errors.name = 'Please tell us your name.';
  else if (name.length > FORM_LIMITS.name) errors.name = `Please keep your name under ${FORM_LIMITS.name} characters.`;

  let priority;
  if (form.askPriority && body.priority !== undefined && body.priority !== '') {
    if (VALID_PRIORITIES.includes(body.priority)) priority = body.priority;
    else errors.priority = 'Choose low, medium, high or critical.';
  }

  let category;
  if (form.askCategory) {
    if (typeof body.category === 'string' && form.categories.includes(body.category)) category = body.category;
    else errors.category = 'Please choose a category.';
  }

  const customFields = {};
  const supplied = body.custom_fields && typeof body.custom_fields === 'object' && !Array.isArray(body.custom_fields) ? body.custom_fields : {};
  for (const cf of form.customFields) {
    const def = definitions.find((d) => String(d.name).toLowerCase() === cf.name.toLowerCase());
    if (!def) continue; // the field was deleted after the form was set up: it is not asked any more
    const raw = supplied[cf.name];
    const value = typeof raw === 'string' ? cleanText(raw, FORM_LIMITS.customValue + 1) : typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : '';
    const required = cf.required || def.required === true;
    if (!value) {
      if (required) errors[`custom_fields.${cf.name}`] = `${cf.label} is required.`;
      continue;
    }
    if (value.length > FORM_LIMITS.customValue) errors[`custom_fields.${cf.name}`] = `${cf.label} is too long.`;
    else if (def.field_type === 'select' && Array.isArray(def.options) && def.options.length && !def.options.map((o) => String(o?.value ?? o?.label ?? o)).includes(value)) errors[`custom_fields.${cf.name}`] = `Choose one of the listed values for ${cf.label}.`;
    else if (def.field_type === 'number' && !Number.isFinite(Number(value))) errors[`custom_fields.${cf.name}`] = `${cf.label} must be a number.`;
    else if (def.field_type === 'email' && !EMAIL_RE.test(value)) errors[`custom_fields.${cf.name}`] = `${cf.label} must be an e-mail address.`;
    else customFields[def.name] = def.field_type === 'number' ? Number(value) : def.field_type === 'boolean' ? value === 'true' : value;
  }

  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, errors, values: { subject, description, email, name, priority, category, customFields } };
}

/** The ticket description: what the visitor wrote plus who and how (plain text, no markup). */
export function formatFormDescription({ description, name, email }) {
  return `${description}\n\n---\nSubmitted through the web request form by ${name ? `${name} <${email}>` : email}`;
}

export const clientHash = (ip, channelId) => crypto.createHash('sha256').update(`${channelId}:${String(ip || '').trim()}`).digest('hex').slice(0, 32);
