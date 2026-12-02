/**
 * LLM provider selection for the AI enhancement service.
 *
 * Environment:
 *   AI_PROVIDER        anthropic | openai | auto (default). auto = Anthropic if ANTHROPIC_API_KEY is set,
 *                      else OpenAI if OPENAI_API_KEY is set, else no LLM (template fallbacks only).
 *   AI_MODEL           model id for the chosen provider (overrides the provider-specific vars below)
 *   ANTHROPIC_MODEL    default: claude-sonnet-5-5   (claude-opus-5-5 for the most demanding work)
 *   OPENAI_MODEL       default: gpt-4o-mini
 *   AI_MAX_TOKENS      default 600
 *   AI_TIMEOUT_MS      default 30000
 *
 * These env vars are the SHARED server-wide key. Since tenant admins can bring their own key (Settings > AI assistant,
 * see tenant-ai.js), the shared key is only the second choice and the operator can switch its use off for tenants with
 * AI_ALLOW_SHARED_KEY=false (default true, so single-tenant installs keep working).
 *
 * Nothing here runs at import time: with no API key the service starts normally and every
 * LLM-backed feature reports "not configured" / falls back to templates.
 */

export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-5';
export const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';

export class LlmRefusalError extends Error {
  constructor(message = 'The model declined to answer') {
    super(message);
    this.name = 'LlmRefusalError';
  }
}

export function resolveLlmConfig(env = process.env) {
  const requested = (env.AI_PROVIDER || 'auto').toLowerCase();
  let provider = null;
  if (requested === 'anthropic') provider = env.ANTHROPIC_API_KEY ? 'anthropic' : null;
  else if (requested === 'openai') provider = env.OPENAI_API_KEY ? 'openai' : null;
  else if (env.ANTHROPIC_API_KEY) provider = 'anthropic';
  else if (env.OPENAI_API_KEY) provider = 'openai';

  const model = provider === 'anthropic'
    ? env.AI_MODEL || env.ANTHROPIC_MODEL || DEFAULT_ANTHROPIC_MODEL
    : provider === 'openai'
      ? env.AI_MODEL || env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL
      : null;

  return {
    provider,
    model,
    maxTokens: parseInt(env.AI_MAX_TOKENS, 10) || 600,
    timeoutMs: parseInt(env.AI_TIMEOUT_MS, 10) || 30000,
    misconfigured: requested !== 'auto' && !provider ? `AI_PROVIDER=${requested} but its API key is not set` : null
  };
}

/**
 * @param {object} deps  { env, Anthropic, OpenAI } - SDK constructors (injected so tests can mock them)
 * @returns {{provider: string|null, model: string|null, configured: boolean, complete: Function}}
 */
export function createLlm({ env = process.env, Anthropic, OpenAI } = {}) {
  const config = resolveLlmConfig(env);
  let client = null;

  if (config.provider === 'anthropic') {
    client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: config.timeoutMs, maxRetries: 2 });
  } else if (config.provider === 'openai') {
    client = new OpenAI({ apiKey: env.OPENAI_API_KEY, timeout: config.timeoutMs, maxRetries: 2 });
  }

  /**
   * Single-turn completion: { text, usage: { input, output } } (token counts exactly as the provider reports them).
   * Throws LlmRefusalError when the model declines (Anthropic stop_reason "refusal").
   */
  async function completeDetailed({ system, prompt, maxTokens }) {
    if (!client) throw new Error('No LLM provider is configured');
    const limit = maxTokens || config.maxTokens;

    if (config.provider === 'anthropic') {
      // No temperature/top_p: current Claude models reject non-default sampling parameters.
      const response = await client.messages.create({
        model: config.model,
        max_tokens: limit,
        ...(system ? { system } : {}),
        messages: [{ role: 'user', content: prompt }]
      });
      const usage = { input: Number(response.usage?.input_tokens) || 0, output: Number(response.usage?.output_tokens) || 0 };
      if (response.stop_reason === 'refusal') throw Object.assign(new LlmRefusalError(), { usage });
      return { text: (response.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(''), usage };
    }

    const response = await client.chat.completions.create({
      model: config.model,
      max_completion_tokens: limit,
      messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }]
    });
    return {
      text: response.choices?.[0]?.message?.content || '',
      usage: { input: Number(response.usage?.prompt_tokens) || 0, output: Number(response.usage?.completion_tokens) || 0 }
    };
  }

  /** Single-turn completion returning plain text (see completeDetailed). */
  async function complete(args) {
    return (await completeDetailed(args)).text;
  }

  return { provider: config.provider, model: config.model, configured: Boolean(client), misconfigured: config.misconfigured, complete, completeDetailed };
}

// ---------------------------------------------------------------------------------------------------------------------
// A tenant's own provider (Settings > AI assistant): plain HTTPS calls, so the key, the base URL and the response are
// fully under our control. Used with the tenant's sealed key, never with the shared env key (that one uses the SDKs above).
// ---------------------------------------------------------------------------------------------------------------------

export const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
export const OPENAI_BASE_URL = 'https://api.openai.com/v1';

export class LlmHttpError extends Error {
  constructor(message, { status = null, code = null } = {}) {
    super(message);
    this.name = 'LlmHttpError';
    this.status = status;
    this.code = code;
  }
}

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** Removes every occurrence of the given secrets (and anything shaped like a bearer token) from a message. */
export function redactSecrets(text, secrets = []) {
  let out = String(text ?? '');
  for (const secret of secrets) {
    if (secret && String(secret).length >= 4) out = out.split(String(secret)).join('[redacted]');
  }
  return out.replace(/\b(sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._~+/=-]{8,})/g, '[redacted]');
}

/**
 * @param {object} cfg
 * @param {'anthropic'|'openai'|'openai_compatible'} cfg.provider
 * @param {string} cfg.model
 * @param {string} [cfg.apiKey]
 * @param {string} [cfg.baseUrl]          required for openai_compatible
 * @param {{post: Function}} cfg.http     axios-like client (injected so tests never touch the network)
 * @param {Function} [cfg.httpOptions]    (url) => axios options with the SSRF-safe agents, evaluated per request
 * @param {Function} [cfg.assertUrl]      async (url) => void, throws when the address is not allowed (checked per request)
 */
export function createHttpLlm({ provider, model, apiKey, baseUrl, http, httpOptions = () => ({}), assertUrl = async () => {}, timeoutMs = 30000, maxTokens = 600 }) {
  const secrets = [apiKey];

  async function completeDetailed({ system, prompt, maxTokens: requested }) {
    const limit = requested || maxTokens;
    let url;
    let headers;
    let body;
    if (provider === 'anthropic') {
      url = ANTHROPIC_API_URL;
      headers = { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' };
      body = { model, max_tokens: limit, ...(system ? { system } : {}), messages: [{ role: 'user', content: prompt }] };
    } else {
      const base = (provider === 'openai' ? OPENAI_BASE_URL : String(baseUrl || '')).replace(/\/+$/, '');
      url = `${base}/chat/completions`;
      headers = { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) };
      const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }];
      // OpenAI's own API wants max_completion_tokens; most OpenAI-compatible servers only know max_tokens.
      body = provider === 'openai' ? { model, max_completion_tokens: limit, messages } : { model, max_tokens: limit, messages };
    }

    await assertUrl(url);
    let response;
    try {
      response = await http.post(url, body, {
        ...httpOptions(url),
        headers,
        timeout: timeoutMs,
        maxContentLength: MAX_RESPONSE_BYTES,
        maxBodyLength: MAX_RESPONSE_BYTES,
        maxRedirects: 0,
        validateStatus: () => true
      });
    } catch (error) {
      const timedOut = error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT';
      throw new LlmHttpError(redactSecrets(timedOut ? 'The provider did not answer in time' : `Could not reach the provider (${error.code || error.message})`, secrets), { code: error.code || null });
    }

    const data = response.data;
    if (response.status < 200 || response.status >= 300) {
      const detail = data?.error?.message || data?.message || (typeof data === 'string' ? data : '');
      const text = redactSecrets(String(detail).replace(/\s+/g, ' ').slice(0, 200), secrets);
      throw new LlmHttpError(`The provider answered HTTP ${response.status}${text ? `: ${text}` : ''}`, { status: response.status });
    }

    if (provider === 'anthropic') {
      const usage = { input: Number(data?.usage?.input_tokens) || 0, output: Number(data?.usage?.output_tokens) || 0 };
      if (data?.stop_reason === 'refusal') throw Object.assign(new LlmRefusalError(), { usage });
      return { text: (data?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(''), usage };
    }
    if (!Array.isArray(data?.choices)) throw new LlmHttpError('The provider answered, but not in the OpenAI chat format');
    return {
      text: data.choices[0]?.message?.content || '',
      usage: { input: Number(data?.usage?.prompt_tokens) || 0, output: Number(data?.usage?.completion_tokens) || 0 }
    };
  }

  return { provider, model, configured: true, completeDetailed, complete: async (args) => (await completeDetailed(args)).text };
}
