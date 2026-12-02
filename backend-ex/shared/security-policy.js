/**
 * Per-tenant security policy (tenant_security_settings.settings): defaults, validation of a change, and the
 * pure rules every service enforces - password rules, IP allowlist, session lifetimes.
 *
 * The policy is STORED by the tenant-service (GET/PUT /tenant/security) and ENFORCED by:
 *   auth-service   password rules (register, reset), session lifetimes (issue + refresh), required two-factor
 *                  enrolment, IP allowlist at sign-in and refresh
 *   sso-service    the same through the shared session store
 *   user-service   password rules (create user, change password)
 *   gateway        IP allowlist on every authenticated request
 *   tenant-service audit log retention job
 *
 * Policies are cached in-process for at most 60 seconds, so a saved change reaches every service within a minute.
 * No Express here; the database is only reached through an injected `pool`.
 */
import net from 'node:net';

export const POLICY_CACHE_MAX_TTL_MS = 60 * 1000;

/** Platform floor: a tenant policy can ask for longer passwords, never for shorter ones. */
export const PLATFORM_MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 128;

export const DEFAULT_SECURITY_POLICY = Object.freeze({
  two_factor_required: false,
  ip_whitelist: Object.freeze([]),
  // Sign users out after this long without activity: the lifetime of a refresh token, renewed on every refresh.
  session_timeout_minutes: 480,
  // Hard cap on a session regardless of activity (hours). 0 = no cap (only the idle timeout applies).
  max_session_age_hours: 0,
  password_policy: Object.freeze({
    min_length: PLATFORM_MIN_PASSWORD_LENGTH,
    require_uppercase: true,
    require_lowercase: true,
    require_numbers: true,
    require_symbols: false,
    history_count: 0, // reject the last N passwords (0 = off)
  }),
  audit_log_retention_days: 90,
});

const clampInt = (value, lo, hi, fallback) => (Number.isInteger(value) && value >= lo && value <= hi ? value : fallback);

/** Stored JSON -> complete, sane policy. Out-of-range / wrong-typed stored values fall back to the default. */
export function mergePolicy(stored) {
  const base = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  const d = DEFAULT_SECURITY_POLICY;
  const pp = base.password_policy && typeof base.password_policy === 'object' ? base.password_policy : {};
  const flag = (v, fallback) => (typeof v === 'boolean' ? v : fallback);
  return {
    two_factor_required: flag(base.two_factor_required, d.two_factor_required),
    ip_whitelist: Array.isArray(base.ip_whitelist) ? base.ip_whitelist.filter((v) => typeof v === 'string') : [],
    session_timeout_minutes: clampInt(base.session_timeout_minutes, 15, 1440, d.session_timeout_minutes),
    max_session_age_hours: clampInt(base.max_session_age_hours, 0, 720, d.max_session_age_hours),
    password_policy: {
      min_length: Math.max(PLATFORM_MIN_PASSWORD_LENGTH, clampInt(pp.min_length, 1, MAX_PASSWORD_LENGTH, d.password_policy.min_length)),
      require_uppercase: flag(pp.require_uppercase, d.password_policy.require_uppercase),
      require_lowercase: flag(pp.require_lowercase, d.password_policy.require_lowercase),
      require_numbers: flag(pp.require_numbers, d.password_policy.require_numbers),
      require_symbols: flag(pp.require_symbols, d.password_policy.require_symbols),
      history_count: clampInt(pp.history_count, 0, 24, d.password_policy.history_count),
    },
    audit_log_retention_days: clampInt(base.audit_log_retention_days, 30, 2555, d.audit_log_retention_days),
  };
}

/** Combines several policies (a user who belongs to several tenants) into the strictest password rules. */
export function strictestPasswordPolicy(policies) {
  const list = policies.length > 0 ? policies : [mergePolicy(null)];
  const out = {
    min_length: PLATFORM_MIN_PASSWORD_LENGTH,
    require_uppercase: false, require_lowercase: false, require_numbers: false, require_symbols: false,
    history_count: 0,
  };
  for (const p of list) {
    const pp = p.password_policy || {};
    out.min_length = Math.max(out.min_length, pp.min_length || 0);
    for (const f of ['require_uppercase', 'require_lowercase', 'require_numbers', 'require_symbols']) out[f] = out[f] || pp[f] === true;
    out.history_count = Math.max(out.history_count, pp.history_count || 0);
  }
  return out;
}

// ---------------------------------------------------------------------------
// IP allowlist
// ---------------------------------------------------------------------------

/** Canonical form of a client address: no brackets / zone id, IPv4-mapped IPv6 unwrapped. '' when it is not an IP. */
export function normalizeIp(raw) {
  if (typeof raw !== 'string') return '';
  let ip = raw.trim().replace(/^\[|\]$/g, '').split('%')[0];
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped) ip = mapped[1];
  return net.isIP(ip) ? ip.toLowerCase() : '';
}

/** Parses one allowlist entry ("203.0.113.7", "10.0.0.0/8", "2001:db8::/32"). Returns null when invalid. */
export function parseIpEntry(entry) {
  if (typeof entry !== 'string') return null;
  const [addrRaw, prefixRaw, ...rest] = entry.trim().split('/');
  if (rest.length > 0) return null;
  const address = normalizeIp(addrRaw);
  if (!address) return null;
  const family = net.isIPv4(address) ? 4 : 6;
  if (prefixRaw === undefined) return { address, family, prefix: null };
  if (!/^\d{1,3}$/.test(prefixRaw)) return null;
  const prefix = parseInt(prefixRaw, 10);
  // "::ffff:a.b.c.d/96+n" written by hand would have been unwrapped to IPv4; keep prefixes meaningful for the family.
  if (prefix > (family === 4 ? 32 : 128)) return null;
  return { address, family, prefix };
}

const compiled = new WeakMap(); // array -> BlockList

function compile(list) {
  let bl = compiled.get(list);
  if (bl) return bl;
  bl = new net.BlockList();
  for (const entry of list) {
    const parsed = parseIpEntry(entry);
    if (!parsed) continue;
    const type = parsed.family === 4 ? 'ipv4' : 'ipv6';
    if (parsed.prefix === null) bl.addAddress(parsed.address, type);
    else bl.addSubnet(parsed.address, parsed.prefix, type);
  }
  compiled.set(list, bl);
  return bl;
}

/** An empty allowlist allows everything. A non-empty one allows only the listed addresses / ranges. */
export function isIpAllowed(ip, list) {
  if (!Array.isArray(list) || list.length === 0) return true;
  const address = normalizeIp(ip);
  if (!address) return false; // unknown client address while an allowlist is active: deny
  return compile(list).check(address, net.isIPv4(address) ? 'ipv4' : 'ipv6');
}

// ---------------------------------------------------------------------------
// Password rules
// ---------------------------------------------------------------------------

/**
 * Returns a user-facing error string, or null when the password satisfies the policy.
 * `context` ({email, name}) is used to reject passwords that contain the account's own e-mail local part.
 */
export function validatePasswordAgainstPolicy(password, policy, context = {}) {
  const pp = policy?.password_policy ? policy.password_policy : policy || DEFAULT_SECURITY_POLICY.password_policy;
  const minLength = Math.max(PLATFORM_MIN_PASSWORD_LENGTH, pp.min_length || 0);
  if (typeof password !== 'string' || password.length < minLength || password.length > MAX_PASSWORD_LENGTH) {
    return `Password must be between ${minLength} and ${MAX_PASSWORD_LENGTH} characters.`;
  }
  const missing = [];
  if (pp.require_uppercase && !/\p{Lu}/u.test(password)) missing.push('an uppercase letter');
  if (pp.require_lowercase && !/\p{Ll}/u.test(password)) missing.push('a lowercase letter');
  if (pp.require_numbers && !/\d/.test(password)) missing.push('a number');
  if (pp.require_symbols && !/[^\p{L}\p{N}\s]/u.test(password)) missing.push('a symbol');
  if (missing.length > 0) return `Password must include ${missing.join(', ').replace(/, ([^,]*)$/, ' and $1')}.`;
  const local = String(context.email || '').split('@')[0].toLowerCase();
  if (local.length >= 4 && password.toLowerCase().includes(local)) return 'Password must not contain your email address.';
  return null;
}

/**
 * True when `password` equals one of the last `count` stored hashes (plus the current hash).
 * `compare(plain, hash)` is bcrypt.compare; `history` is newest-first hashes.
 */
export async function matchesRecentPassword(password, hashes, count, compare) {
  if (!count || count <= 0) return false;
  for (const hash of hashes.slice(0, count)) {
    if (hash && (await compare(password, hash))) return true;
  }
  return false;
}

export const PASSWORD_REUSED_MESSAGE = (count) =>
  `You cannot reuse any of your last ${count} password${count === 1 ? '' : 's'}. Choose a new one.`;

/** Rows to look at for a history check: the current hash plus up to `count - 1` previous ones. */
export async function recentPasswordHashes(pool, userId, count) {
  const [current, past] = await Promise.all([
    pool.query('SELECT password_hash FROM users WHERE id = $1', [userId]),
    pool.query('SELECT password_hash FROM user_password_history WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2', [userId, Math.max(1, count)]),
  ]);
  return [current.rows[0]?.password_hash, ...past.rows.map((r) => r.password_hash)].filter(Boolean);
}

/** Remembers a password hash that is being replaced (kept: the newest 24). */
export async function rememberPasswordHash(pool, userId, oldHash) {
  if (!oldHash) return;
  await pool.query('INSERT INTO user_password_history (user_id, password_hash) VALUES ($1, $2)', [userId, oldHash]);
  await pool.query(
    `DELETE FROM user_password_history WHERE user_id = $1 AND id NOT IN (
       SELECT id FROM user_password_history WHERE user_id = $1 ORDER BY created_at DESC LIMIT 24)`,
    [userId]
  );
}

// ---------------------------------------------------------------------------
// Session lifetimes
// ---------------------------------------------------------------------------

/**
 * Lifetimes of the tokens issued now for a session that started at `startedAtMs`.
 *   idle        the refresh token is valid this long (refreshTtlSeconds is the platform ceiling)
 *   max age     the session can never outlive startedAt + max_session_age_hours
 * `expired` is true when the maximum session age has already passed (the refresh must be refused).
 */
export function computeSessionLifetimes(policy, { startedAtMs, nowMs = Date.now(), refreshTtlSeconds, accessTtlSeconds }) {
  const idleSeconds = Math.min(refreshTtlSeconds, policy.session_timeout_minutes * 60);
  const endMs = policy.max_session_age_hours > 0 ? startedAtMs + policy.max_session_age_hours * 3600 * 1000 : Infinity;
  const remainingSeconds = Math.floor((endMs - nowMs) / 1000);
  if (remainingSeconds <= 0) return { expired: true, refreshTtlSeconds: 0, accessTtlSeconds: 0 };
  return {
    expired: false,
    refreshTtlSeconds: Math.max(1, Math.min(idleSeconds, remainingSeconds)),
    // never longer than the idle window or the session itself
    accessTtlSeconds: Math.max(1, Math.min(accessTtlSeconds, idleSeconds, remainingSeconds)),
  };
}

/** "15m" / "900" / "2h" -> seconds (jsonwebtoken `expiresIn` notation); falls back to 15 minutes. */
export function durationToSeconds(value, fallback = 900) {
  if (typeof value === 'number' && value > 0) return Math.floor(value);
  const m = /^(\d+)\s*(s|m|h|d)?$/i.exec(String(value || '').trim());
  if (!m) return fallback;
  const n = parseInt(m[1], 10);
  return n * ({ s: 1, m: 60, h: 3600, d: 86400 }[(m[2] || 's').toLowerCase()]);
}

// ---------------------------------------------------------------------------
// Validation of a PUT /tenant/security body
// ---------------------------------------------------------------------------

/** Validates the fields present in `body`; returns an error string or null. */
export function validateSecurityPatch(body) {
  const { two_factor_required, ip_whitelist, session_timeout_minutes, max_session_age_hours, password_policy, audit_log_retention_days } = body;
  const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  if (two_factor_required !== undefined && typeof two_factor_required !== 'boolean') return 'two_factor_required must be a boolean';
  if (ip_whitelist !== undefined) {
    if (!Array.isArray(ip_whitelist) || ip_whitelist.length > 500) return 'ip_whitelist must be an array of at most 500 entries';
    const bad = ip_whitelist.find((ip) => parseIpEntry(ip) === null);
    if (bad !== undefined) return `"${String(bad).slice(0, 60)}" is not a valid IP address or CIDR range`;
  }
  if (session_timeout_minutes !== undefined && !intIn(session_timeout_minutes, 15, 1440)) return 'session_timeout_minutes must be an integer between 15 and 1440';
  if (max_session_age_hours !== undefined && !intIn(max_session_age_hours, 0, 720)) return 'max_session_age_hours must be an integer between 0 (no limit) and 720';
  if (audit_log_retention_days !== undefined && !intIn(audit_log_retention_days, 30, 2555)) return 'audit_log_retention_days must be an integer between 30 and 2555';
  if (password_policy !== undefined) {
    if (!password_policy || typeof password_policy !== 'object' || Array.isArray(password_policy)) return 'password_policy must be an object';
    if (password_policy.min_length !== undefined && !intIn(password_policy.min_length, PLATFORM_MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH)) {
      return `password_policy.min_length must be an integer between ${PLATFORM_MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH}`;
    }
    if (password_policy.history_count !== undefined && !intIn(password_policy.history_count, 0, 24)) return 'password_policy.history_count must be an integer between 0 and 24';
    for (const flag of ['require_uppercase', 'require_lowercase', 'require_numbers', 'require_symbols']) {
      if (password_policy[flag] !== undefined && typeof password_policy[flag] !== 'boolean') return `password_policy.${flag} must be a boolean`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Cached policy lookup
// ---------------------------------------------------------------------------

/**
 * Reads tenant_security_settings with a small in-process cache (TTL capped at 60 s).
 * A database error returns the last known policy; with nothing cached it returns the defaults (or throws with
 * `{strict: true}`), so a database hiccup never turns into a lock-out by itself.
 */
export function createPolicyStore({ pool, ttlMs = POLICY_CACHE_MAX_TTL_MS, now = Date.now, log = console, maxEntries = 5000 }) {
  const ttl = Math.max(0, Math.min(ttlMs, POLICY_CACHE_MAX_TTL_MS));
  const cache = new Map(); // tenantId -> { policy, at }
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  async function get(tenantId, { strict = false } = {}) {
    if (!tenantId || !UUID.test(String(tenantId))) return mergePolicy(null);
    const hit = cache.get(tenantId);
    if (hit && now() - hit.at < ttl) return hit.policy;
    try {
      const r = await pool.query('SELECT settings FROM tenant_security_settings WHERE tenant_id = $1', [tenantId]);
      const policy = mergePolicy(r.rows[0]?.settings);
      if (cache.size >= maxEntries) cache.clear();
      cache.set(tenantId, { policy, at: now() });
      return policy;
    } catch (error) {
      log.error?.('security-policy: could not load the tenant policy:', error.message);
      if (hit) return hit.policy;
      if (strict) throw error;
      return mergePolicy(null);
    }
  }

  return {
    get,
    invalidate(tenantId) { if (tenantId) cache.delete(tenantId); else cache.clear(); },
  };
}

/**
 * Password rules that apply to a user: the strictest of the policies of every tenant the user belongs to
 * (accounts are global rows shared by their tenants). With no membership (sign-up) the defaults apply.
 */
export async function loadUserPasswordPolicy(pool, policyStore, userId) {
  const r = await pool.query('SELECT tenant_id FROM tenant_memberships WHERE user_id = $1', [userId]);
  const policies = await Promise.all(r.rows.map((row) => policyStore.get(row.tenant_id)));
  return strictestPasswordPolicy(policies);
}

/**
 * One call for "may this user choose this new password": rules + history. Returns an error string or null.
 * `compare` is bcrypt.compare.
 */
export async function checkNewPassword({ pool, policyStore, userId, password, context, compare }) {
  const pp = await loadUserPasswordPolicy(pool, policyStore, userId);
  const invalid = validatePasswordAgainstPolicy(password, pp, context);
  if (invalid) return invalid;
  if (pp.history_count > 0) {
    const hashes = await recentPasswordHashes(pool, userId, pp.history_count);
    if (await matchesRecentPassword(password, hashes, pp.history_count, compare)) return PASSWORD_REUSED_MESSAGE(pp.history_count);
  }
  return null;
}
