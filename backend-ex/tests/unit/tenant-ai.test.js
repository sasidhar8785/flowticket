import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createRequire } from 'node:module';
import {
  createTenantAi, resolveSource, hasOwnConfig, aiPolicy, validateBaseUrl, AiLimitError, AiSettingsError, aadFor, legacyHandle
} from '../../microservices/ai-enhanced-service/lib/tenant-ai.js';
import { createAiSettingsRoutes } from '../../microservices/ai-enhanced-service/lib/settings-routes.js';
import { createHttpLlm, redactSecrets } from '../../microservices/ai-enhanced-service/lib/llm.js';
import { open } from '../../shared/secret-box.js';
import { stripSecrets } from '../../shared/tenant-audit.js';

const require = createRequire(import.meta.url);
const { createRouteGuard } = require('../../shared/route-rules.cjs');
const { effectiveRules } = require('../../shared/service-permissions.cjs');

const T1 = '10000000-0000-0000-0000-0000000000a1';
const T2 = '10000000-0000-0000-0000-0000000000a2';
const U1 = '20000000-0000-0000-0000-0000000000b1';
const ENV = { INTEGRATION_ENCRYPTION_KEY: 'a'.repeat(64) };
const KEY_A = 'sk-tenant-A-super-secret-key-123456';
const SECRET_PROMPT = 'My password is hunter2 and my card is 4111111111111111';

/** In-memory stand-in for the three tables, answering exactly the statements tenant-ai.js issues. */
function fakePool() {
  const config = new Map();
  const logs = [];
  return {
    config, logs,
    async query(sql, params = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s.startsWith('SELECT * FROM ai_tenant_config')) return { rows: config.has(params[0]) ? [{ ...config.get(params[0]) }] : [] };
      if (s.includes("interval '1 hour'")) {
        const hourAgo = Date.now() - 3600_000;
        return { rows: [{ n: logs.filter((l) => l.tenant_id === params[0] && l.created > hourAgo && l.feature !== 'test').length }] };
      }
      if (s.includes("date_trunc('month'")) {
        const mine = logs.filter((l) => l.tenant_id === params[0]);
        const sum = (rows) => rows.reduce((t, l) => t + l.input_tokens + l.output_tokens, 0);
        return { rows: [{ all_tokens: sum(mine), shared_tokens: sum(mine.filter((l) => l.key_source === 'shared')) }] };
      }
      if (s.startsWith('INSERT INTO ai_request_logs')) {
        const [tenant_id, user_id, endpoint, ms, success, error_message, feature, provider, model, input_tokens, output_tokens, key_source, status] = params;
        logs.push({ tenant_id, user_id, endpoint, ms, success, error_message, feature, provider, model, input_tokens, output_tokens, key_source, status, created: Date.now(), params });
        return { rows: [] };
      }
      if (s.startsWith('INSERT INTO ai_tenant_config')) {
        const [tenant_id, provider, model, base_url, api_key_sealed, key_updated_at, hourly, cap, updated_by, dflt] = params;
        const old = config.get(tenant_id);
        config.set(tenant_id, { tenant_id, provider, model, base_url, api_key_sealed, key_updated_at, updated_by, monthly_token_cap: cap, max_ai_requests_per_hour: hourly ?? old?.max_ai_requests_per_hour ?? dflt });
        return { rows: [] };
      }
      if (s.startsWith('UPDATE ai_tenant_config SET api_key_sealed = NULL')) {
        const row = config.get(params[0]);
        row.api_key_sealed = null; row.key_updated_at = null;
        return { rows: [] };
      }
      throw new Error(`unexpected SQL: ${s.slice(0, 80)}`);
    }
  };
}

const sharedLlm = (over = {}) => ({ configured: true, provider: 'openai', model: 'shared-model', completeDetailed: vi.fn(async () => ({ text: 'from shared', usage: { input: 5, output: 7 } })), ...over });
const openaiReply = (text = 'ok', usage = { prompt_tokens: 11, completion_tokens: 3 }) => ({ status: 200, data: { choices: [{ message: { content: text } }], usage } });
const make = ({ env = {}, shared = sharedLlm(), http } = {}) => {
  const pool = fakePool();
  const httpClient = http || { post: vi.fn(async () => openaiReply()) };
  const ai = createTenantAi({ pool, shared, env: { ...ENV, ...env }, httpClient, logger: { warn: vi.fn(), error: vi.fn() } });
  return { ai, pool, httpClient, shared };
};

describe('resolution order', () => {
  const policy = (o = {}) => ({ allowSharedKey: true, ...o });
  const own = { provider: 'anthropic', api_key_sealed: 'v1:x', model: null };

  it("prefers the tenant's own key, then the shared key, then rules", () => {
    expect(resolveSource({ row: own, policy: policy(), shared: sharedLlm() })).toMatchObject({ source: 'tenant', provider: 'anthropic', model: 'claude-sonnet-5-5' });
    expect(resolveSource({ row: null, policy: policy(), shared: sharedLlm() })).toMatchObject({ source: 'shared', provider: 'openai' });
    expect(resolveSource({ row: null, policy: policy(), shared: { configured: false } })).toMatchObject({ source: 'rules', reason: 'not_configured' });
  });

  it('never shares the server key when the operator turned sharing off (AI_ALLOW_SHARED_KEY=false)', () => {
    expect(aiPolicy({}).allowSharedKey).toBe(true);
    expect(aiPolicy({ AI_ALLOW_SHARED_KEY: 'false' }).allowSharedKey).toBe(false);
    expect(aiPolicy({ AI_ALLOW_SHARED_KEY: '0' }).allowSharedKey).toBe(false);
    expect(resolveSource({ row: null, policy: policy({ allowSharedKey: false }), shared: sharedLlm() })).toMatchObject({ source: 'rules', reason: 'shared_key_disabled' });
    // the tenant's own key still works
    expect(resolveSource({ row: own, policy: policy({ allowSharedKey: false }), shared: sharedLlm() }).source).toBe('tenant');
  });

  it('needs a key (or, for an OpenAI-compatible server, an address) to count as configured', () => {
    expect(hasOwnConfig({ provider: 'openai', api_key_sealed: null })).toBe(false);
    expect(hasOwnConfig({ provider: 'openai_compatible', base_url: 'https://x.example/v1', api_key_sealed: null })).toBe(true);
    expect(hasOwnConfig({ provider: 'nope', api_key_sealed: 'v1:x' })).toBe(false);
    expect(hasOwnConfig(null)).toBe(false);
  });
});

describe('key sealing and redaction', () => {
  it('stores the key sealed to the tenant, never returns it, and a copy in another tenant does not open', async () => {
    const { ai, pool } = make();
    const { settings } = await ai.saveSettings(T1, U1, { provider: 'openai', apiKey: KEY_A });
    const stored = pool.config.get(T1).api_key_sealed;
    expect(stored).toMatch(/^v1:/);
    expect(stored).not.toContain(KEY_A);
    expect(open(stored, aadFor(T1), ENV)).toBe(KEY_A);
    expect(() => open(stored, aadFor(T2), ENV)).toThrow();
    expect(settings).toMatchObject({ keySet: true, provider: 'openai', model: 'gpt-4o-mini' });
    expect(JSON.stringify(settings)).not.toContain(KEY_A);
    expect(JSON.stringify(settings)).not.toContain('api_key');
    expect(JSON.stringify(await ai.getSettings(T1))).not.toContain(KEY_A);
  });

  it('redacts keys and token shapes from provider errors and audit details', () => {
    expect(redactSecrets(`bad key ${KEY_A} sent`, [KEY_A])).not.toContain(KEY_A);
    expect(redactSecrets('Incorrect API key provided: sk-abcdefghijklmnop', [])).toBe('Incorrect API key provided: [redacted]');
    expect(redactSecrets('Authorization: Bearer abcdefghijklmnop12345', [])).toContain('[redacted]');
    expect(stripSecrets({ provider: 'x', apiKey: 'k', smtpPassword: 'p', keyChanged: true, nested: { token: 't', ok: 1 } })).toEqual({ provider: 'x', keyChanged: true, nested: { ok: 1 } });
  });

  it('refuses to store keys without an encryption key, and rejects malformed keys', async () => {
    const pool = fakePool();
    const ai = createTenantAi({ pool, shared: sharedLlm(), env: {}, logger: { warn() {} } });
    await expect(ai.saveSettings(T1, U1, { provider: 'openai', apiKey: KEY_A })).rejects.toMatchObject({ status: 503 });
    const { ai: ok } = make();
    await expect(ok.saveSettings(T1, U1, { provider: 'openai', apiKey: 'short' })).rejects.toBeInstanceOf(AiSettingsError);
    await expect(ok.saveSettings(T1, U1, { provider: 'openai', apiKey: 'has a space in it 1234' })).rejects.toBeInstanceOf(AiSettingsError);
    await expect(ok.saveSettings(T1, U1, { provider: 'openai' })).rejects.toThrow(/API key/);
    await expect(ok.saveSettings(T1, U1, { provider: 'bogus', apiKey: KEY_A })).rejects.toThrow(/provider/);
  });

  it('rotates the key, discards it when the provider changes, and removes it on request', async () => {
    const { ai, pool } = make();
    await ai.saveSettings(T1, U1, { provider: 'openai', apiKey: KEY_A });
    const first = pool.config.get(T1).api_key_sealed;
    await ai.saveSettings(T1, U1, { apiKey: 'sk-rotated-key-7890123456' });
    expect(pool.config.get(T1).api_key_sealed).not.toBe(first);
    // editing limits keeps the key
    await ai.saveSettings(T1, U1, { maxRequestsPerHour: 5 });
    expect(open(pool.config.get(T1).api_key_sealed, aadFor(T1), ENV)).toBe('sk-rotated-key-7890123456');
    // another provider must not inherit the old key
    await expect(ai.saveSettings(T1, U1, { provider: 'anthropic' })).rejects.toThrow(/Anthropic.*API key/);
    expect((await ai.removeKey(T1, U1)).keySet).toBe(false);
    await expect(ai.removeKey(T1, U1)).rejects.toMatchObject({ status: 404 });
  });
});

describe('SSRF guard for the OpenAI-compatible address', () => {
  it.each(['http://127.0.0.1:8000/v1', 'https://127.0.0.1/v1', 'https://localhost/v1', 'https://169.254.169.254/latest', 'https://10.0.0.5/v1', 'ftp://example.com/v1', 'https://user:pw@93.184.216.34/v1'])('refuses %s', async (url) => {
    const { ai } = make();
    await expect(ai.saveSettings(T1, U1, { provider: 'openai_compatible', model: 'm', baseUrl: url })).rejects.toThrow(/not allowed|must use https|Invalid|credentials/i);
  });

  it('accepts a public address, and private ones only with AI_ALLOW_PRIVATE_HOSTS=true', async () => {
    expect(await validateBaseUrl('https://93.184.216.34/v1/')).toBe('https://93.184.216.34/v1');
    await expect(validateBaseUrl('http://127.0.0.1:9/v1')).rejects.toThrow(/AI_ALLOW_PRIVATE_HOSTS/);
    expect(await validateBaseUrl('http://127.0.0.1:9/v1', { allowPrivate: true })).toBe('http://127.0.0.1:9/v1');
    const { ai } = make({ env: { AI_ALLOW_PRIVATE_HOSTS: 'true' } });
    const { settings } = await ai.saveSettings(T1, U1, { provider: 'openai_compatible', model: 'llama', baseUrl: 'http://127.0.0.1:9/v1' });
    expect(settings).toMatchObject({ provider: 'openai_compatible', baseUrl: 'http://127.0.0.1:9/v1', keySet: false, active: { source: 'tenant' } });
  });

  it('re-checks the saved address at call time', async () => {
    const http = { post: vi.fn() };
    const llm = createHttpLlm({ provider: 'openai_compatible', model: 'm', baseUrl: 'https://10.0.0.5/v1', http, assertUrl: (u) => validateBaseUrl(u) });
    await expect(llm.complete({ prompt: 'x' })).rejects.toThrow(/not allowed/);
    expect(http.post).not.toHaveBeenCalled();
  });

  it('discards the key when the address changes (it must not travel to a new host)', async () => {
    const { ai, pool } = make({ env: { AI_ALLOW_PRIVATE_HOSTS: 'true' } });
    await ai.saveSettings(T1, U1, { provider: 'openai_compatible', model: 'm', baseUrl: 'http://127.0.0.1:9/v1', apiKey: KEY_A });
    expect(pool.config.get(T1).api_key_sealed).toBeTruthy();
    await ai.saveSettings(T1, U1, { provider: 'openai_compatible', baseUrl: 'http://127.0.0.1:10/v1' });
    expect(pool.config.get(T1).api_key_sealed).toBeNull();
  });
});

describe('calls, metering and limits', () => {
  const useOwnKey = async (ai, tenant = T1) => ai.saveSettings(tenant, U1, { provider: 'openai', model: 'gpt-test', apiKey: KEY_A });

  it("uses the tenant's own key and meters tokens without storing the prompt or the answer", async () => {
    const { ai, pool, httpClient, shared } = make({ http: { post: vi.fn(async () => openaiReply('ANSWER-TEXT-XYZ')) } });
    await useOwnKey(ai);
    const session = await ai.handle(T1, U1);
    expect(session).toMatchObject({ source: 'tenant', configured: true, provider: 'openai', model: 'gpt-test' });
    const text = await session.complete({ feature: 'summary', system: 'sys', prompt: SECRET_PROMPT });
    expect(text).toBe('ANSWER-TEXT-XYZ');
    const [url, body, opts] = httpClient.post.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(opts.headers.authorization).toBe(`Bearer ${KEY_A}`);
    expect(body.model).toBe('gpt-test');
    expect(shared.completeDetailed).not.toHaveBeenCalled();

    expect(pool.logs).toHaveLength(1);
    expect(pool.logs[0]).toMatchObject({ tenant_id: T1, user_id: U1, feature: 'summary', provider: 'openai', model: 'gpt-test', input_tokens: 11, output_tokens: 3, key_source: 'tenant', status: 'ok', success: true });
    expect(pool.logs[0].ms).toBeGreaterThanOrEqual(0);
    const dump = JSON.stringify(pool.logs[0].params);
    expect(dump).not.toContain('hunter2');
    expect(dump).not.toContain(KEY_A);
    expect(dump).not.toContain('ANSWER-TEXT'); // the answer text is not stored either
    expect(pool.logs[0].params).toHaveLength(13); // request_data / response_data are not even written
  });

  it('sends Anthropic requests in the Messages format with the tenant key', async () => {
    const http = { post: vi.fn(async () => ({ status: 200, data: { content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 4, output_tokens: 2 }, stop_reason: 'end_turn' } })) };
    const { ai, pool } = make({ http });
    await ai.saveSettings(T1, U1, { provider: 'anthropic', apiKey: KEY_A });
    const s = await ai.handle(T1, null);
    expect(await s.complete({ feature: 'classify', system: 'sys', prompt: 'p' })).toBe('hi');
    const [url, body, opts] = http.post.mock.calls[0];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(opts.headers['x-api-key']).toBe(KEY_A);
    expect(body).toMatchObject({ model: 'claude-sonnet-5-5', system: 'sys', messages: [{ role: 'user', content: 'p' }] });
    expect(pool.logs[0]).toMatchObject({ input_tokens: 4, output_tokens: 2, user_id: null });
  });

  it('isolates tenants: one tenant\'s key is never used for another, and logs are tenant scoped', async () => {
    const { ai, pool, httpClient, shared } = make();
    await useOwnKey(ai, T1);
    const other = await ai.handle(T2, null);
    expect(other.source).toBe('shared');
    await other.complete({ feature: 'summary', prompt: 'x' });
    expect(httpClient.post).not.toHaveBeenCalled(); // tenant A's key was not used
    expect(shared.completeDetailed).toHaveBeenCalledTimes(1);
    expect(pool.logs.map((l) => [l.tenant_id, l.key_source])).toEqual([[T2, 'shared']]);

    const none = createTenantAi({ pool: fakePool(), shared: { configured: false }, env: ENV, httpClient, logger: { warn() {} } });
    const rules = await none.handle(T2, null);
    expect(rules).toMatchObject({ source: 'rules', configured: false });
    await expect(rules.complete({ prompt: 'x' })).rejects.toBeInstanceOf(AiLimitError);
    expect(rules.fallbackReason).toBe('not_configured');
  });

  it("another tenant's limit does not affect this one", async () => {
    const { ai } = make();
    await useOwnKey(ai, T1);
    await ai.saveSettings(T1, U1, { maxRequestsPerHour: 0 });
    const blocked = await ai.handle(T1, null);
    await expect(blocked.complete({ prompt: 'x' })).rejects.toMatchObject({ code: 'hourly_limit' });
    await useOwnKey(ai, T2);
    const fine = await ai.handle(T2, null);
    expect(await fine.complete({ prompt: 'x' })).toBe('ok');
  });

  it('falls back cleanly when the hourly limit is reached: no provider call, a clear message', async () => {
    const { ai, pool, httpClient } = make();
    await useOwnKey(ai);
    await ai.saveSettings(T1, U1, { maxRequestsPerHour: 2 });
    for (let i = 0; i < 2; i += 1) await (await ai.handle(T1, null)).complete({ feature: 'summary', prompt: 'x' });
    const third = await ai.handle(T1, null);
    await expect(third.complete({ feature: 'summary', prompt: 'x' })).rejects.toBeInstanceOf(AiLimitError);
    expect(third).toMatchObject({ fallbackReason: 'hourly_limit' });
    expect(third.fallbackMessage).toMatch(/limit of 2 AI requests per hour.*rule-based/);
    expect(httpClient.post).toHaveBeenCalledTimes(2);
    expect(pool.logs).toHaveLength(2);
    // test calls do not count against the hourly limit
    expect(await ai.testConnection(T1, U1)).toMatchObject({ ok: true });
  });

  it('enforces the monthly token cap, and the operator cap only on the shared key', async () => {
    const { ai, pool } = make();
    await useOwnKey(ai);
    await ai.saveSettings(T1, U1, { monthlyTokenCap: 20 });
    await (await ai.handle(T1, null)).complete({ prompt: 'a' }); // 14 tokens
    await (await ai.handle(T1, null)).complete({ prompt: 'a' }); // 28 tokens, over the cap now
    const capped = await ai.handle(T1, null);
    await expect(capped.complete({ prompt: 'a' })).rejects.toMatchObject({ code: 'monthly_cap' });
    expect(capped.fallbackMessage).toMatch(/monthly AI token cap/);
    expect(pool.logs).toHaveLength(2);

    const shared = make({ env: { AI_SHARED_MONTHLY_TOKEN_CAP: '10' } });
    const s1 = await shared.ai.handle(T2, null);
    expect(await s1.complete({ prompt: 'x' })).toBe('from shared'); // 12 tokens
    await expect(s1.complete({ prompt: 'x' })).rejects.toMatchObject({ code: 'monthly_cap' });
    // the same cap does not apply to a tenant's own key
    await shared.ai.saveSettings(T2, U1, { provider: 'openai', apiKey: KEY_A });
    expect(await (await shared.ai.handle(T2, null)).complete({ prompt: 'x' })).toBe('ok');
  });

  it('meters a failed call without the provider text and never leaks the key', async () => {
    const http = { post: vi.fn(async () => ({ status: 401, data: { error: { message: `Incorrect API key provided: ${KEY_A}. Prompt was: ${SECRET_PROMPT}` } } })) };
    const { ai, pool } = make({ http });
    await useOwnKey(ai);
    const s = await ai.handle(T1, null);
    const err = await s.complete({ feature: 'smart_reply', prompt: SECRET_PROMPT }).catch((e) => e);
    expect(err.message).not.toContain(KEY_A);
    expect(s.fallbackReason).toBe('provider_error');
    expect(pool.logs[0]).toMatchObject({ status: 'error', success: false, error_message: 'http_401', input_tokens: 0 });
    expect(JSON.stringify(pool.logs[0].params)).not.toContain('hunter2');
    const test = await ai.testConnection(T1, U1);
    expect(test.ok).toBe(false);
    expect(JSON.stringify(test)).not.toContain(KEY_A);
  });

  it('reports a clear result from the connection test and refuses when nothing is set up', async () => {
    const { ai } = make({ shared: { configured: false } });
    expect(await ai.testConnection(T1, U1)).toMatchObject({ ok: false, source: 'rules', error: expect.stringMatching(/not set up|No AI provider/) });
    await useOwnKey(ai);
    expect(await ai.testConnection(T1, U1)).toMatchObject({ ok: true, source: 'tenant', provider: 'openai', reply: 'ok' });
  });

  it('keeps the legacy single-llm handle working', async () => {
    const llm = { configured: true, provider: 'anthropic', model: 'm', complete: vi.fn(async () => 'x') };
    const h = legacyHandle(llm);
    expect(h).toMatchObject({ configured: true, source: 'shared' });
    expect(await h.complete({ prompt: 'p' })).toBe('x');
  });
});

describe('role checks on the settings routes (admin only)', () => {
  const rules = effectiveRules('ai-enhanced-service');
  const build = (role) => {
    const { ai, pool } = make();
    const app = express();
    app.use(express.json());
    app.use(createRouteGuard({ authenticate: (req, res, next) => { req.user = { id: U1, tenantId: T1, role }; next(); }, rules, defaultLevel: 'admin' }));
    app.use(createAiSettingsRoutes({ tenantAi: ai, pool: { query: async () => ({ rows: [] }) }, rateLimit: () => (req, res, next) => next(), rateLimitUserKey: () => 'k', logger: { warn() {}, error() {} } }));
    return app;
  };
  const calls = [['get', '/ai/settings'], ['put', '/ai/settings'], ['delete', '/ai/settings/key'], ['post', '/ai/settings/test'], ['get', '/ai/usage']];

  it.each(['viewer', 'customer', 'agent'])('answers 403 to a %s on every route', async (role) => {
    const app = build(role);
    for (const [m, p] of calls) expect((await request(app)[m](p).send({})).status, `${m} ${p}`).toBe(403);
  });

  it.each(['tenant_admin', 'admin', 'global_admin'])('lets a %s read and save settings, and never returns the key', async (role) => {
    const app = build(role);
    const saved = await request(app).put('/ai/settings').send({ provider: 'openai', apiKey: KEY_A });
    expect(saved.status).toBe(200);
    expect(saved.body.data.keySet).toBe(true);
    expect(saved.text).not.toContain(KEY_A);
    const got = await request(app).get('/ai/settings');
    expect(got.status).toBe(200);
    expect(got.text).not.toContain(KEY_A);
    expect((await request(app).put('/ai/settings').send({ provider: 'openai', apiKey: 'x' })).status).toBe(400);
  });
});
