/**
 * Per-tenant AI settings: which provider / model / API key a tenant uses, which key an AI call really runs on, the limits
 * that apply to it and the metering row each call leaves behind.
 *
 * Resolution order for EVERY AI call of a tenant (resolveSource):
 *   1. the tenant's own key (Settings > AI assistant), sealed with the tenant id as additional authenticated data
 *   2. the server-wide key from the environment (ANTHROPIC_API_KEY / OPENAI_API_KEY), only when the operator allows
 *      sharing it: AI_ALLOW_SHARED_KEY (default true; false on hosted installs that don't pay for their tenants' AI)
 *   3. the built-in rule-based assistant (no model, no cost)
 * A tenant that has its own key never silently falls back to the shared key, and a key is only ever decrypted for the
 * tenant that owns it.
 *
 * Metering: one row in ai_request_logs per call (tenant, user, feature, provider, model, input/output tokens as the
 * provider reports them, latency, status, key source). Prompts and responses are never stored.
 *
 * Limits: max_ai_requests_per_hour (ai_tenant_config, tenant admin sets it), an optional monthly token cap
 * (monthly_token_cap, same for either key) and an optional operator cap for the shared key (AI_SHARED_MONTHLY_TOKEN_CAP,
 * tokens per tenant per month). A limit makes complete() throw AiLimitError; every caller already answers with the
 * rule-based path then, so a ticket action never fails because of AI.
 *
 * Environment:
 *   AI_ALLOW_SHARED_KEY=true|false        share the server-wide key with tenants that have none (default true)
 *   AI_ALLOW_PRIVATE_HOSTS=true           allow a private / loopback / http OpenAI-compatible base URL (self-hosted models;
 *                                         never on shared hosting). Default: https and public addresses only.
 *   AI_DEFAULT_REQUESTS_PER_HOUR          hourly limit of tenants without their own value (default 100)
 *   AI_SHARED_MONTHLY_TOKEN_CAP           tokens per tenant per month on the shared key (default: no cap)
 */
import http from 'node:http';
import https from 'node:https';
import axios from 'axios';
import { seal, open, isSecretBoxConfigured } from '../../../shared/secret-box.js';
import { assertSafeUrl, safeLookup } from '../../../shared/ssrf-guard.js';
import { createHttpLlm, redactSecrets, DEFAULT_ANTHROPIC_MODEL, DEFAULT_OPENAI_MODEL, LlmRefusalError } from './llm.js';

export const PROVIDERS = Object.freeze({
  anthropic: { id: 'anthropic', label: 'Anthropic (Claude)', defaultModel: DEFAULT_ANTHROPIC_MODEL, models: [DEFAULT_ANTHROPIC_MODEL, 'claude-opus-5-5', 'claude-haiku-4-5'], needsKey: true, needsBaseUrl: false },
  openai: { id: 'openai', label: 'OpenAI', defaultModel: DEFAULT_OPENAI_MODEL, models: [DEFAULT_OPENAI_MODEL, 'gpt-4o', 'gpt-4.1-mini'], needsKey: true, needsBaseUrl: false },
  openai_compatible: { id: 'openai_compatible', label: 'OpenAI-compatible server', defaultModel: '', models: [], needsKey: false, needsBaseUrl: true }
});

export const FEATURES = Object.freeze(['smart_reply', 'summary', 'classify', 'next_steps', 'test']);
export const SOURCE_LABELS = Object.freeze({
  tenant: 'Using your key',
  shared: 'Using the shared server key',
  rules: 'Built-in rule-based assistant'
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,119}$/;
const MAX_HOURLY_LIMIT = 100000;
const MAX_MONTHLY_CAP = 1_000_000_000_000;

export class AiSettingsError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'AiSettingsError';
    this.status = status;
  }
}

/** Thrown by complete() when the call must not be made (code: not_configured | hourly_limit | monthly_cap | key_unreadable). */
export class AiLimitError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AiLimitError';
    this.code = code;
  }
}

export const aadFor = (tenantId) => `ai-key:${tenantId}`;
const falsy = (v) => ['false', '0', 'no', 'off'].includes(String(v ?? '').trim().toLowerCase());
const posInt = (v) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};

export function aiPolicy(env = process.env) {
  return {
    allowSharedKey: !falsy(env.AI_ALLOW_SHARED_KEY),
    allowPrivateHosts: env.AI_ALLOW_PRIVATE_HOSTS === 'true',
    defaultHourlyLimit: posInt(env.AI_DEFAULT_REQUESTS_PER_HOUR) ?? 100,
    sharedMonthlyTokenCap: posInt(env.AI_SHARED_MONTHLY_TOKEN_CAP)
  };
}

/** True when the row holds a usable own configuration of the tenant. */
export function hasOwnConfig(row) {
  if (!row || !row.provider || !PROVIDERS[row.provider]) return false;
  const p = PROVIDERS[row.provider];
  if (p.needsKey && !row.api_key_sealed) return false;
  if (p.needsBaseUrl && !row.base_url) return false;
  return true;
}

/**
 * Which key a call runs on. Pure: the row of ai_tenant_config (or null), the policy and the shared LLM from the environment.
 * @returns {{source: 'tenant'|'shared'|'rules', provider: string|null, model: string|null, baseUrl?: string|null, reason: string|null}}
 */
export function resolveSource({ row, policy, shared }) {
  if (hasOwnConfig(row)) {
    return { source: 'tenant', provider: row.provider, model: row.model || PROVIDERS[row.provider].defaultModel, baseUrl: row.base_url || null, reason: null };
  }
  if (policy.allowSharedKey && shared?.configured) {
    return { source: 'shared', provider: shared.provider, model: shared.model, baseUrl: null, reason: null };
  }
  const reason = shared?.configured && !policy.allowSharedKey ? 'shared_key_disabled' : 'not_configured';
  return { source: 'rules', provider: null, model: null, baseUrl: null, reason };
}

/** Validates an OpenAI-compatible base URL (https and public unless the operator allowed private hosts). Returns the normalised URL. */
export async function validateBaseUrl(raw, { allowPrivate = false } = {}) {
  const text = String(raw ?? '').trim();
  if (!text) throw new AiSettingsError('Enter the address of the server, for example https://models.example.com/v1');
  if (text.length > 500) throw new AiSettingsError('The address is too long');
  try {
    const url = await assertSafeUrl(text, { allowPrivate, allowHttp: allowPrivate });
    if (url.search || url.hash) throw new AiSettingsError('Leave out the query string and fragment of the address');
    return url.toString().replace(/\/+$/, '');
  } catch (error) {
    if (error instanceof AiSettingsError) throw error;
    const hint = allowPrivate ? '' : ' Private, local and plain http addresses are blocked unless the server operator sets AI_ALLOW_PRIVATE_HOSTS=true.';
    throw new AiSettingsError(`This address is not allowed: ${error.message}.${hint}`);
  }
}

/** axios options that re-check every resolved address when the socket connects (anti DNS-rebinding). */
export function safeHttpOptions({ allowPrivate = false } = {}) {
  if (allowPrivate) return { proxy: false, maxRedirects: 0 };
  return { httpAgent: new http.Agent({ lookup: safeLookup }), httpsAgent: new https.Agent({ lookup: safeLookup }), proxy: false, maxRedirects: 0 };
}

const cleanUuid = (value) => (value && UUID_RE.test(String(value)) ? String(value) : null);

/**
 * @param {object} deps
 * @param {{query: Function}} deps.pool
 * @param {object} deps.shared      the env based LLM (createLlm()): { configured, provider, model, completeDetailed }
 * @param {object} [deps.env]
 * @param {{post: Function}} [deps.httpClient]  axios-like; tests inject a fake
 */
export function createTenantAi({ pool, shared, env = process.env, httpClient = axios, logger = console, now = () => Date.now() }) {
  const policy = aiPolicy(env);

  async function loadRow(tenantId) {
    const r = await pool.query('SELECT * FROM ai_tenant_config WHERE tenant_id = $1', [tenantId]);
    return r.rows[0] || null;
  }

  const hourlyLimitOf = (row) => (Number.isInteger(row?.max_ai_requests_per_hour) ? row.max_ai_requests_per_hour : policy.defaultHourlyLimit);

  async function usageNow(tenantId, row) {
    const [hour, month] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS n FROM ai_request_logs WHERE tenant_id = $1 AND created_at > now() - interval '1 hour' AND COALESCE(feature, '') <> 'test'`, [tenantId]),
      pool.query(
        `SELECT COALESCE(SUM(input_tokens + output_tokens), 0)::bigint AS all_tokens,
                COALESCE(SUM(input_tokens + output_tokens) FILTER (WHERE key_source = 'shared'), 0)::bigint AS shared_tokens
           FROM ai_request_logs WHERE tenant_id = $1 AND created_at >= date_trunc('month', now())`, [tenantId])
    ]);
    return {
      hourly: { used: hour.rows[0].n, limit: hourlyLimitOf(row) },
      monthly: {
        tokens: Number(month.rows[0].all_tokens), sharedTokens: Number(month.rows[0].shared_tokens),
        cap: row?.monthly_token_cap != null ? Number(row.monthly_token_cap) : null,
        sharedCap: policy.sharedMonthlyTokenCap
      }
    };
  }

  async function recordCall({ tenantId, userId, feature, provider, model, source, status, ms, usage, errorCode }) {
    try {
      await pool.query(
        `INSERT INTO ai_request_logs (tenant_id, user_id, endpoint, processing_time_ms, success, error_message, feature, provider, model, input_tokens, output_tokens, key_source, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [tenantId, cleanUuid(userId), feature, ms, status === 'ok', errorCode || null, feature, provider, model, usage?.input || 0, usage?.output || 0, source, status]
      );
    } catch (error) {
      logger.warn?.(`AI usage row not written: ${error.message}`);
    }
  }

  function openKey(row, tenantId) {
    return open(row.api_key_sealed, aadFor(tenantId), env);
  }

  function buildClient(resolved, apiKey) {
    if (resolved.source === 'shared') return shared;
    const allowPrivate = policy.allowPrivateHosts;
    return createHttpLlm({
      provider: resolved.provider, model: resolved.model, apiKey, baseUrl: resolved.baseUrl, http: httpClient,
      timeoutMs: Number.parseInt(env.AI_TIMEOUT_MS, 10) || 30000,
      maxTokens: Number.parseInt(env.AI_MAX_TOKENS, 10) || 600,
      httpOptions: () => safeHttpOptions({ allowPrivate }),
      // Re-validate at call time: the saved address may have been fine when it was stored and the policy or DNS changed since.
      assertUrl: resolved.provider === 'openai_compatible' ? (url) => assertSafeUrl(url, { allowPrivate, allowHttp: allowPrivate }).then(() => {}) : undefined
    });
  }

  /**
   * One AI session for a request: resolves the source once, then complete() checks the limits, calls the model and writes the
   * metering row. After a fallback, `fallbackReason` says why (hourly_limit | monthly_cap | provider_error | refused | ...).
   */
  async function handle(tenantId, userId = null) {
    let row = null;
    try { row = await loadRow(tenantId); } catch (error) { logger.warn?.(`AI settings not readable, using the shared/rule-based path: ${error.message}`); }
    const resolved = resolveSource({ row, policy, shared });
    const session = {
      tenantId, source: resolved.source, provider: resolved.provider, model: resolved.model,
      configured: resolved.source !== 'rules', fallbackReason: null, fallbackMessage: null,

      async complete({ feature = 'smart_reply', system, prompt, maxTokens, skipLimits = false } = {}) {
        const fail = (code, message) => { session.fallbackReason = code; session.fallbackMessage = message; return new AiLimitError(code, message); };
        if (resolved.source === 'rules') throw fail('not_configured', 'AI is not set up for this organization.');

        let apiKey = null;
        if (resolved.source === 'tenant' && row.api_key_sealed) {
          try { apiKey = openKey(row, tenantId); } catch { throw fail('key_unreadable', 'The saved API key can no longer be read. Enter it again in Settings > AI assistant.'); }
        }

        if (!skipLimits) {
          const u = await usageNow(tenantId, row);
          if (u.hourly.used >= u.hourly.limit) {
            throw fail('hourly_limit', `This organization reached its limit of ${u.hourly.limit} AI requests per hour. The built-in rule-based assistant is used until the hour is over.`);
          }
          if (u.monthly.cap != null && u.monthly.tokens >= u.monthly.cap) {
            throw fail('monthly_cap', 'This organization used its monthly AI token cap. The built-in rule-based assistant is used until next month.');
          }
          if (resolved.source === 'shared' && u.monthly.sharedCap != null && u.monthly.sharedTokens >= u.monthly.sharedCap) {
            throw fail('monthly_cap', 'This organization used its monthly allowance of the shared AI key. Add your own key in Settings > AI assistant, or the rule-based assistant is used until next month.');
          }
        }

        const started = now();
        const client = buildClient(resolved, apiKey);
        try {
          const out = await client.completeDetailed({ system, prompt, maxTokens });
          await recordCall({ tenantId, userId, feature, provider: resolved.provider, model: resolved.model, source: resolved.source, status: 'ok', ms: now() - started, usage: out.usage });
          return out.text;
        } catch (error) {
          const refused = error instanceof LlmRefusalError;
          const code = refused ? 'refused' : error.status ? `http_${error.status}` : error.code || 'error';
          await recordCall({ tenantId, userId, feature, provider: resolved.provider, model: resolved.model, source: resolved.source, status: refused ? 'refused' : 'error', ms: now() - started, usage: error.usage, errorCode: String(code).slice(0, 60) });
          session.fallbackReason = refused ? 'refused' : 'provider_error';
          // A provider message can echo parts of the request: never keep or forward more than a redacted, short one.
          session.fallbackMessage = redactSecrets(error.message, [apiKey]).slice(0, 300);
          error.message = session.fallbackMessage;
          throw error;
        }
      }
    };
    return session;
  }

  // ---------------------------------------------------------------- settings (admin)
  function activeOf(row) {
    const r = resolveSource({ row, policy, shared });
    return { source: r.source, label: SOURCE_LABELS[r.source], provider: r.provider, model: r.model, reason: r.reason };
  }

  async function getSettings(tenantId) {
    const row = await loadRow(tenantId);
    const usage = await usageNow(tenantId, row);
    return {
      provider: row?.provider || null,
      model: row?.model || null,
      baseUrl: row?.base_url || null,
      keySet: Boolean(row?.api_key_sealed),
      keyUpdatedAt: row?.key_updated_at || null,
      maxRequestsPerHour: hourlyLimitOf(row),
      monthlyTokenCap: row?.monthly_token_cap != null ? Number(row.monthly_token_cap) : null,
      active: activeOf(row),
      sharedKey: { available: Boolean(shared?.configured) && policy.allowSharedKey, allowed: policy.allowSharedKey },
      encryptionAvailable: isSecretBoxConfigured(env),
      privateHostsAllowed: policy.allowPrivateHosts,
      providers: Object.values(PROVIDERS),
      limits: { hourly: usage.hourly, monthly: { tokens: usage.monthly.tokens, cap: usage.monthly.cap } }
    };
  }

  function parseLimit(value, { min, max, label, nullable }) {
    if (value === undefined) return undefined;
    if (value === null || value === '') {
      if (nullable) return null;
      throw new AiSettingsError(`${label} is required`);
    }
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) throw new AiSettingsError(`${label} must be a whole number from ${min} to ${max.toLocaleString('en-US')}`);
    return n;
  }

  /**
   * @param {object} input { provider, model, baseUrl, apiKey, maxRequestsPerHour, monthlyTokenCap }; every field is optional.
   * The key is only replaced when a new one is sent. Changing the provider or the address discards the old key (it must
   * not be sent somewhere the person who entered it did not intend).
   */
  async function saveSettings(tenantId, actorId, input = {}) {
    const body = input && typeof input === 'object' ? input : {};
    const row = await loadRow(tenantId);

    const hourly = parseLimit(body.maxRequestsPerHour, { min: 0, max: MAX_HOURLY_LIMIT, label: 'The hourly limit', nullable: false });
    const cap = parseLimit(body.monthlyTokenCap, { min: 1, max: MAX_MONTHLY_CAP, label: 'The monthly token cap', nullable: true });

    let provider = row?.provider || null;
    let model = row?.model || null;
    let baseUrl = row?.base_url || null;
    let sealed = row?.api_key_sealed || null;
    let keyUpdatedAt = row?.key_updated_at || null;
    let keyChanged = false;
    const providerTouched = body.provider !== undefined;

    if (providerTouched) {
      if (body.provider === null || body.provider === '') {
        provider = null; model = null; baseUrl = null; sealed = null; keyUpdatedAt = null;
      } else {
        if (!PROVIDERS[body.provider]) throw new AiSettingsError(`The provider must be one of ${Object.keys(PROVIDERS).join(', ')}`);
        const spec = PROVIDERS[body.provider];
        const newBase = spec.needsBaseUrl ? await validateBaseUrl(body.baseUrl ?? row?.base_url, { allowPrivate: policy.allowPrivateHosts }) : null;
        if (provider !== body.provider || baseUrl !== newBase) {
          if (sealed) keyChanged = true;
          sealed = null; keyUpdatedAt = null; // the old key stays with the old provider / address
        }
        provider = body.provider;
        baseUrl = newBase;
        const m = body.model === undefined ? (row?.provider === provider ? model : null) : String(body.model ?? '').trim();
        model = m || spec.defaultModel || null;
        if (!model) throw new AiSettingsError('Enter the model name your server expects');
        if (!MODEL_RE.test(model)) throw new AiSettingsError('The model name may only contain letters, digits and . _ : / @ -');
      }
    } else if (body.model !== undefined || body.baseUrl !== undefined) {
      throw new AiSettingsError('Choose a provider first');
    }

    if (body.apiKey !== undefined && body.apiKey !== null && body.apiKey !== '') {
      if (!provider) throw new AiSettingsError('Choose a provider before entering a key');
      const key = String(body.apiKey);
      if (key.length < 8 || key.length > 500 || /[\s\u0000-\u001f]/.test(key)) throw new AiSettingsError('That does not look like an API key (8 to 500 characters, no spaces)');
      if (!isSecretBoxConfigured(env)) throw new AiSettingsError('Keys cannot be stored: the server operator has to set INTEGRATION_ENCRYPTION_KEY first.', 503);
      sealed = seal(key, aadFor(tenantId), env);
      keyUpdatedAt = new Date();
      keyChanged = true;
    }
    if (provider && PROVIDERS[provider].needsKey && !sealed) throw new AiSettingsError(`Enter your ${PROVIDERS[provider].label} API key`);

    await pool.query(
      `INSERT INTO ai_tenant_config (tenant_id, provider, model, base_url, api_key_sealed, key_updated_at, max_ai_requests_per_hour, monthly_token_cap, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::int, $10::int), $8, $9, now())
       ON CONFLICT (tenant_id) DO UPDATE SET
         provider = EXCLUDED.provider, model = EXCLUDED.model, base_url = EXCLUDED.base_url,
         api_key_sealed = EXCLUDED.api_key_sealed, key_updated_at = EXCLUDED.key_updated_at,
         max_ai_requests_per_hour = CASE WHEN $7::int IS NULL THEN ai_tenant_config.max_ai_requests_per_hour ELSE $7::int END,
         monthly_token_cap = EXCLUDED.monthly_token_cap,
         updated_by = $9, updated_at = now()`,
      [tenantId, provider, model, baseUrl, sealed, keyUpdatedAt, hourly ?? null, cap === undefined ? (row?.monthly_token_cap ?? null) : cap, cleanUuid(actorId), policy.defaultHourlyLimit]
    );

    return {
      settings: await getSettings(tenantId),
      // what an audit row may say: names and flags, never values
      audit: { provider, model, baseUrl, keyChanged, maxRequestsPerHour: hourly ?? undefined, monthlyTokenCap: cap }
    };
  }

  async function removeKey(tenantId, actorId) {
    const row = await loadRow(tenantId);
    if (!row?.api_key_sealed) throw new AiSettingsError('There is no saved key to remove', 404);
    await pool.query('UPDATE ai_tenant_config SET api_key_sealed = NULL, key_updated_at = NULL, updated_by = $2, updated_at = now() WHERE tenant_id = $1', [tenantId, cleanUuid(actorId)]);
    return getSettings(tenantId);
  }

  /** A tiny real call on whatever key is active; reports the real result. Never throws. */
  async function testConnection(tenantId, userId) {
    const session = await handle(tenantId, userId);
    if (!session.configured) return { ok: false, source: session.source, label: SOURCE_LABELS[session.source], error: 'No AI provider is set up yet. Save your provider and key first.' };
    const started = now();
    try {
      const text = await session.complete({ feature: 'test', prompt: 'Reply with the single word OK.', maxTokens: 16, skipLimits: true });
      return { ok: true, source: session.source, label: SOURCE_LABELS[session.source], provider: session.provider, model: session.model, latencyMs: now() - started, reply: String(text || '').trim().slice(0, 40) };
    } catch (error) {
      return { ok: false, source: session.source, label: SOURCE_LABELS[session.source], provider: session.provider, model: session.model, latencyMs: now() - started, error: String(error.message || 'The call failed').slice(0, 300) };
    }
  }

  /** Requests and tokens of the last `days` days, by feature, by day and by key source. Tenant scoped. */
  async function usage(tenantId, days = 7) {
    const span = days === 30 ? 30 : 7;
    const [byFeature, byDay, bySource, row] = await Promise.all([
      pool.query(
        `SELECT COALESCE(feature, endpoint) AS feature, COUNT(*)::int AS requests, COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
                COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens, COUNT(*) FILTER (WHERE NOT success)::int AS errors
           FROM ai_request_logs WHERE tenant_id = $1 AND created_at >= now() - ($2::int * interval '1 day') GROUP BY 1 ORDER BY 2 DESC`, [tenantId, span]),
      pool.query(
        `SELECT to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day, COUNT(*)::int AS requests,
                COALESCE(SUM(input_tokens + output_tokens), 0)::bigint AS tokens
           FROM ai_request_logs WHERE tenant_id = $1 AND created_at >= now() - ($2::int * interval '1 day') GROUP BY 1 ORDER BY 1`, [tenantId, span]),
      pool.query(
        `SELECT COALESCE(key_source, 'unknown') AS source, COUNT(*)::int AS requests, COALESCE(SUM(input_tokens + output_tokens), 0)::bigint AS tokens
           FROM ai_request_logs WHERE tenant_id = $1 AND created_at >= now() - ($2::int * interval '1 day') GROUP BY 1`, [tenantId, span]),
      loadRow(tenantId)
    ]);
    const features = byFeature.rows.map((r) => ({ feature: r.feature, requests: r.requests, inputTokens: Number(r.input_tokens), outputTokens: Number(r.output_tokens), errors: r.errors }));
    const map = new Map(byDay.rows.map((r) => [r.day, { requests: r.requests, tokens: Number(r.tokens) }]));
    const daily = [];
    const today = new Date(now());
    for (let i = span - 1; i >= 0; i -= 1) {
      const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i)).toISOString().slice(0, 10);
      daily.push({ date: d, ...(map.get(d) || { requests: 0, tokens: 0 }) });
    }
    const totals = features.reduce((t, f) => ({ requests: t.requests + f.requests, inputTokens: t.inputTokens + f.inputTokens, outputTokens: t.outputTokens + f.outputTokens, errors: t.errors + f.errors }), { requests: 0, inputTokens: 0, outputTokens: 0, errors: 0 });
    const now2 = await usageNow(tenantId, row);
    return {
      days: span, totals, features, daily,
      bySource: Object.fromEntries(bySource.rows.map((r) => [r.source, { requests: r.requests, tokens: Number(r.tokens) }])),
      limits: { hourly: now2.hourly, monthly: { tokens: now2.monthly.tokens, cap: now2.monthly.cap } }
    };
  }

  /** What /ai/config reports to staff. */
  async function describe(tenantId) {
    let row = null;
    try { row = await loadRow(tenantId); } catch { /* fall back to the shared view */ }
    return activeOf(row);
  }

  return { policy, handle, getSettings, saveSettings, removeKey, testConnection, usage, describe, loadRow };
}

/** Handle for the legacy single `llm` (no tenant awareness): used by tests and by callers that bring only an llm. */
export function legacyHandle(llm) {
  return {
    configured: Boolean(llm?.configured), source: llm?.configured ? 'shared' : 'rules', provider: llm?.provider ?? null, model: llm?.model ?? null,
    fallbackReason: null, fallbackMessage: null,
    complete: ({ system, prompt, maxTokens } = {}) => llm.complete({ system, prompt, maxTokens })
  };
}
