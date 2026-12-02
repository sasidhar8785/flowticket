/**
 * Platform-wide switches (table `platform_settings`, migration 300) that global administrators manage in
 * Admin > Settings > Quick settings, read by the services that enforce them:
 *
 *   maintenance_mode         API gateway: 503 for everyone but global admins (shared/maintenance.js)
 *   debug_mode               verbose request / diagnostic logging (debugLog below, gateway request log)
 *   email_notifications      notification-service EmailService: off = notification e-mails are not sent
 *   auto_approve_users       auth-service register (SIGNUP_MODE=open): on (default) = sign-ups become users at once, off = they wait in User approvals
 *
 * Values are cached for a few seconds (default 5) so a toggle reaches every service almost at once without a query per
 * request. A lookup failure keeps the last known value (or the default) - a database blip must never turn into a
 * maintenance page or silence all e-mail.
 */
import pg from 'pg';

export const PLATFORM_SETTING_DEFAULTS = Object.freeze({
  maintenance_mode: Object.freeze({
    enabled: false,
    message: 'FlowTicket is undergoing scheduled maintenance. Please try again in a few minutes.',
  }),
  debug_mode: Object.freeze({ enabled: false }),
  email_notifications: Object.freeze({ enabled: true }),
  auto_approve_users: Object.freeze({ enabled: true }),
});

/** Hosted installs with paid plans set FLOWTICKET_PLAN_ENFORCEMENT=true; self-hosted installs run unlimited. */
export function isPlanEnforcementEnabled(env = process.env) {
  return ['true', '1', 'yes', 'on'].includes(String(env.FLOWTICKET_PLAN_ENFORCEMENT || '').toLowerCase());
}

export const PLATFORM_SETTING_KEYS = Object.freeze(Object.keys(PLATFORM_SETTING_DEFAULTS));

/** Small pg pool for settings lookups (same connection settings as every other service). */
export function createSettingsPool(env = process.env) {
  const config = env.DATABASE_URL
    ? { connectionString: env.DATABASE_URL }
    : {
      host: env.DB_HOST || 'localhost',
      port: env.DB_PORT || 5434,
      database: env.DB_NAME || 'flowticket',
      user: env.DB_USER || 'flowticket',
      password: env.DB_PASSWORD,
    };
  return new pg.Pool({ ...config, max: 2, idleTimeoutMillis: 30000, connectionTimeoutMillis: 3000 });
}

/** Validates and normalises a partial update. Returns { value } or { error }. */
export function sanitizePlatformSetting(key, input) {
  if (!PLATFORM_SETTING_KEYS.includes(key)) return { error: `Unknown setting "${key}"` };
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { error: `Setting "${key}" must be an object like { "enabled": true }` };
  }
  if (typeof input.enabled !== 'boolean') return { error: `Setting "${key}" needs a boolean "enabled"` };
  const value = { enabled: input.enabled };
  if (key === 'maintenance_mode') {
    const message = input.message === undefined ? undefined : String(input.message).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    if (message !== undefined && message.length > 500) return { error: 'The maintenance message can be at most 500 characters' };
    value.message = message || PLATFORM_SETTING_DEFAULTS.maintenance_mode.message;
  }
  return { value };
}

export function createPlatformSettings({ pool, ttlMs = 5000, log = console } = {}) {
  let cache = null; // { values, at }
  let inflight = null;

  async function load() {
    const { rows } = await pool.query('SELECT setting_key, value FROM platform_settings');
    const values = {};
    for (const key of PLATFORM_SETTING_KEYS) values[key] = { ...PLATFORM_SETTING_DEFAULTS[key] };
    for (const row of rows) {
      if (PLATFORM_SETTING_KEYS.includes(row.setting_key) && row.value && typeof row.value === 'object') {
        values[row.setting_key] = { ...PLATFORM_SETTING_DEFAULTS[row.setting_key], ...row.value };
      }
    }
    return values;
  }

  /** All settings, merged with the defaults. */
  async function getAll({ fresh = false } = {}) {
    if (!fresh && cache && Date.now() - cache.at < ttlMs) return cache.values;
    if (!inflight) {
      inflight = load()
        .then((values) => { cache = { values, at: Date.now() }; return values; })
        .catch((error) => {
          log.warn?.('PLATFORM SETTINGS: lookup failed, using the last known values:', error.message);
          if (!cache) {
            const values = {};
            for (const key of PLATFORM_SETTING_KEYS) values[key] = { ...PLATFORM_SETTING_DEFAULTS[key] };
            // Do not pin the defaults for the whole TTL: retry soon.
            cache = { values, at: Date.now() - ttlMs + 1000 };
          }
          return cache.values;
        })
        .finally(() => { inflight = null; });
    }
    return inflight;
  }

  async function get(key, options) {
    return (await getAll(options))[key];
  }

  async function isEnabled(key, fallback = false) {
    const value = await get(key);
    return typeof value?.enabled === 'boolean' ? value.enabled : fallback;
  }

  /** Last known snapshot without waiting (undefined before the first load). Used by synchronous loggers. */
  function peek(key) {
    return cache?.values?.[key];
  }

  function invalidate() { cache = null; }

  return { getAll, get, isEnabled, peek, invalidate };
}

/**
 * A console wrapper that only prints while debug mode is on. `settings` is a createPlatformSettings() instance;
 * the flag is refreshed in the background every few seconds (the timer never keeps the process alive).
 */
export function createDebugLogger(settings, service = 'service', { refreshMs = 5000, log = console } = {}) {
  const refresh = () => settings.getAll().catch(() => {});
  refresh();
  const timer = setInterval(refresh, refreshMs);
  timer.unref?.();
  const enabled = () => settings.peek('debug_mode')?.enabled === true;
  const debug = (...args) => { if (enabled()) log.log(`[debug:${service}]`, ...args); };
  debug.enabled = enabled;
  return debug;
}
