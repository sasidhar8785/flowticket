/**
 * Profile fields of PUT /users/me (migration 320): contact details, job info and regional preferences.
 * Pure helpers (no Express, no database) so the validation is unit-testable.
 */

export const PROFILE_LANGUAGES = ['en', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'ja', 'zh', 'hi'];
export const PROFILE_DATE_FORMATS = ['locale', 'mdy', 'dmy', 'ymd'];

/** Columns of `users` (alias u) returned to the signed-in user, plus when the avatar last changed. */
export const PROFILE_COLUMNS = `u.first_name, u.last_name, u.phone, u.department, u.job_title,
        u.timezone, u.language, u.date_format, u.avatar_url,
        (SELECT ua.updated_at FROM user_avatars ua WHERE ua.user_id = u.id) AS avatar_updated_at`;

export function isValidTimeZone(zone) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** "Ada Lovelace King" -> first "Ada", last "Lovelace King". */
export function splitName(full) {
  const parts = String(full || '').trim().split(/\s+/).filter(Boolean);
  return { first_name: parts[0] || null, last_name: parts.slice(1).join(' ') || null };
}

const TEXT_FIELDS = [
  ['first_name', 100, 'First name'],
  ['last_name', 100, 'Last name'],
  ['phone', 40, 'Phone number'],
  ['department', 100, 'Department'],
  ['job_title', 100, 'Job title'],
];

/**
 * Validates the optional profile fields of a request body.
 * Returns { values } (column -> value; empty strings become NULL) or { error }.
 * Only keys present in the body are returned, so a partial update never clears other fields.
 */
export function parseProfileFields(body = {}) {
  const values = {};
  for (const [key, max, label] of TEXT_FIELDS) {
    if (body[key] === undefined) continue;
    if (body[key] !== null && typeof body[key] !== 'string') return { error: `${label} must be text` };
    const v = body[key] === null ? '' : body[key].trim();
    if (v.length > max) return { error: `${label} must be at most ${max} characters` };
    values[key] = v || null;
  }
  if (values.phone && !/^[0-9+()\-.\s]{3,40}$/.test(values.phone)) {
    return { error: 'Enter a valid phone number' };
  }
  for (const [key, allowed, label] of [
    ['language', PROFILE_LANGUAGES, 'Language'],
    ['date_format', PROFILE_DATE_FORMATS, 'Date format'],
  ]) {
    if (body[key] === undefined) continue;
    if (body[key] === null || body[key] === '') { values[key] = null; continue; }
    if (!allowed.includes(body[key])) return { error: `${label} is not supported` };
    values[key] = body[key];
  }
  if (body.timezone !== undefined) {
    if (body.timezone === null || body.timezone === '') values.timezone = null;
    else if (typeof body.timezone !== 'string' || !isValidTimeZone(body.timezone)) {
      return { error: 'Timezone is not a valid IANA time zone' };
    } else values.timezone = body.timezone;
  }
  return { values };
}
