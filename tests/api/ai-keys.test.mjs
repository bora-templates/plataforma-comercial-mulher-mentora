import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { validateAnthropicKey, validateGeminiKey, validateGroqKey, validateOpenAIKey } from '../../src/lib/ai-keys.ts';

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; });
const answer = (status, error) => { globalThis.fetch = async () => Response.json(error ? { error } : {}, { status }); };

test('chave boa passa', async () => { answer(200); assert.deepEqual(await validateOpenAIKey(' sk-proj-abc '), { ok: true }); });
test('cada recusa diz o motivo', async () => {
  const cases = [
    [429, { code: 'insufficient_quota', message: 'You exceeded your current quota' }, /sem crédito/],
    [401, { code: 'invalid_api_key', message: 'Incorrect API key provided' }, /não reconheceu/],
    [401, { message: 'You have insufficient permissions. Missing scopes: model.request' }, /restrita/],
    [403, { code: 'model_not_found', message: 'Project does not have access to model gpt-6-luna' }, /não tem acesso/],
  ];
  for (const [status, error, expected] of cases) {
    answer(status, error);
    const result = await validateOpenAIKey('sk-abc');
    assert.equal(result.ok, false);
    assert.match(result.message, expected);
  }
});
test('limite por minuto não reprova a chave', async () => { answer(429, { code: 'rate_limit_exceeded', message: 'Rate limit' }); assert.equal((await validateOpenAIKey('sk-abc')).ok, true); });
test('formato errado nem chama a OpenAI', async () => {
  globalThis.fetch = async () => { throw new Error('não devia chamar'); };
  for (const key of ['abc', 'sk-ant-abc', 'sk-abc...xyz', 'sk-abc def']) assert.equal((await validateOpenAIKey(key)).ok, false);
});
test('chave da Anthropic: boa passa e cada recusa diz o motivo', async () => {
  answer(200);
  assert.deepEqual(await validateAnthropicKey(' sk-ant-abc '), { ok: true });
  const cases = [
    [400, 'Your credit balance is too low to access the Anthropic API', /sem crédito/],
    [401, 'invalid x-api-key', /não reconheceu/],
    [404, 'model: claude-haiku-5-5', /não tem acesso/],
  ];
  for (const [status, message, expected] of cases) {
    answer(status, { message });
    assert.match((await validateAnthropicKey('sk-ant-abc')).message, expected);
  }
  answer(429, { message: 'rate limit' });
  assert.equal((await validateAnthropicKey('sk-ant-abc')).ok, true);
  assert.equal((await validateAnthropicKey('sk-proj-abc')).ok, false);
});

test('Gemini: chave boa passa, e cada recusa diz o motivo', async () => {
  const boa = 'chave-do-gemini-com-mais-de-vinte';
  answer(200);
  assert.deepEqual(await validateGeminiKey(` ${boa} `), { ok: true });
  answer(429, { code: 'rate_limit_exceeded', message: 'Rate limit' });
  assert.equal((await validateGeminiKey(boa)).ok, true);
  for (const [status, error, expected] of [
    [401, { code: 'authentication', message: 'API key missing, invalid, or expired' }, /não reconheceu/],
    [400, { code: 400, message: 'API key not valid. Please pass a valid API key.' }, /não reconheceu/],
    [402, { code: 'payment_required', message: 'Prepay balance depleted' }, /sem cobrança ativa ou sem saldo/],
    [400, { code: 'failed_precondition', message: 'Billing is disabled' }, /sem cobrança ativa ou sem saldo/],
    [403, { code: 'permission_denied', message: 'Permission denied' }, /não tem acesso/],
    [404, { code: 'model_not_found', message: 'Model not found' }, /não tem acesso/],
    [500, { code: 'api_error', message: 'Internal' }, /respondeu 500/],
  ]) {
    answer(status, error);
    assert.match((await validateGeminiKey(boa)).message, expected);
  }
  for (const key of ['curta', 'sk-proj-abcdefghijklmnopqrstuvwxyz', 'sk-ant-abcdefghijklmnopqrstuvwxyz', 'chave do gemini com espaco no meio', 'chave-cortada...com-reticencias']) {
    assert.equal((await validateGeminiKey(key)).ok, false);
  }
});

test('chave da Groq: boa passa, Grok da xAI é avisado e recusa diz o motivo', async () => {
  globalThis.fetch = async () => Response.json({ data: [{ id: 'whisper-large-v3' }] });
  assert.deepEqual(await validateGroqKey(' gsk_abc '), { ok: true });
  assert.match((await validateGroqKey('xai-abc')).message, /com Q/);
  assert.match((await validateGroqKey('abc')).message, /gsk_/);
  globalThis.fetch = async () => Response.json({ data: [] });
  assert.match((await validateGroqKey('gsk_abc')).message, /não tem acesso/);
  answer(401, { message: 'Invalid API Key' });
  assert.match((await validateGroqKey('gsk_abc')).message, /não reconheceu/);
});
