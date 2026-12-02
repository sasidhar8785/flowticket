import { describe, it, expect, vi } from 'vitest';
import { createLlm, resolveLlmConfig, LlmRefusalError, DEFAULT_ANTHROPIC_MODEL } from '../../microservices/ai-enhanced-service/lib/llm.js';

const makeAnthropic = (response) => {
  const create = vi.fn().mockResolvedValue(response);
  const ctor = vi.fn().mockImplementation(() => ({ messages: { create } }));
  return { ctor, create };
};

describe('LLM provider config', () => {
  it('is unconfigured (not crashing) with no keys', () => {
    const llm = createLlm({ env: {} });
    expect(llm).toMatchObject({ configured: false, provider: null, model: null });
    return expect(llm.complete({ prompt: 'x' })).rejects.toThrow(/No LLM provider/);
  });

  it('defaults Anthropic to claude-sonnet-5-5 and honours env overrides', () => {
    expect(resolveLlmConfig({ ANTHROPIC_API_KEY: 'k' })).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5-5' });
    expect(DEFAULT_ANTHROPIC_MODEL).toBe('claude-sonnet-5-5');
    expect(resolveLlmConfig({ ANTHROPIC_API_KEY: 'k', ANTHROPIC_MODEL: 'claude-opus-5-5' }).model).toBe('claude-opus-5-5');
    expect(resolveLlmConfig({ ANTHROPIC_API_KEY: 'k', AI_MODEL: 'claude-opus-5-5', ANTHROPIC_MODEL: 'x' }).model).toBe('claude-opus-5-5');
  });

  it('auto prefers Anthropic, AI_PROVIDER forces a provider, and a missing key is reported', () => {
    expect(resolveLlmConfig({ ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o' }).provider).toBe('anthropic');
    expect(resolveLlmConfig({ ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', AI_PROVIDER: 'openai' }).provider).toBe('openai');
    const bad = resolveLlmConfig({ AI_PROVIDER: 'anthropic' });
    expect(bad.provider).toBe(null);
    expect(bad.misconfigured).toMatch(/API key is not set/);
  });
});

describe('Anthropic completion', () => {
  it('calls messages.create with model/max_tokens/system and no sampling params, returning text blocks only', async () => {
    const { ctor, create } = makeAnthropic({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'Hello ' }, { type: 'text', text: 'world' }] });
    const llm = createLlm({ env: { ANTHROPIC_API_KEY: 'sk-test' }, Anthropic: ctor });
    const text = await llm.complete({ system: 'sys', prompt: 'hi' });
    expect(text).toBe('Hello world');
    const body = create.mock.calls[0][0];
    expect(body).toMatchObject({ model: 'claude-sonnet-5-5', max_tokens: 600, system: 'sys', messages: [{ role: 'user', content: 'hi' }] });
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('top_p');
    expect(ctor.mock.calls[0][0]).toMatchObject({ apiKey: 'sk-test', timeout: 30000 });
  });

  it('throws LlmRefusalError on a refusal stop reason', async () => {
    const { ctor } = makeAnthropic({ stop_reason: 'refusal', content: [] });
    const llm = createLlm({ env: { ANTHROPIC_API_KEY: 'k' }, Anthropic: ctor });
    await expect(llm.complete({ prompt: 'x' })).rejects.toBeInstanceOf(LlmRefusalError);
  });
});

describe('OpenAI completion', () => {
  it('uses chat.completions with the configured model', async () => {
    const create = vi.fn().mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });
    const OpenAI = vi.fn().mockImplementation(() => ({ chat: { completions: { create } } }));
    const llm = createLlm({ env: { OPENAI_API_KEY: 'k', AI_PROVIDER: 'openai', OPENAI_MODEL: 'gpt-4o' }, OpenAI });
    expect(await llm.complete({ system: 's', prompt: 'p', maxTokens: 50 })).toBe('ok');
    expect(create.mock.calls[0][0]).toMatchObject({ model: 'gpt-4o', max_completion_tokens: 50 });
    expect(create.mock.calls[0][0].messages[0]).toEqual({ role: 'system', content: 's' });
  });
});
