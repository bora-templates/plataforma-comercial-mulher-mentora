import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseEmbedder, chooseLLM, lightModel, LLM_MODELS } from '../../supabase/functions/_shared/llm.ts';
import { AI_PROVIDERS, currentModel } from '../../src/lib/ai-models.ts';

test('a tela oferece os mesmos modelos que o motor aceita', () => {
  for (const p of ['openai', 'claude', 'gemini']) {
    assert.deepEqual(AI_PROVIDERS[p].modelos.map((m) => m.id), LLM_MODELS[p].all);
    assert.equal(AI_PROVIDERS[p].padrao, LLM_MODELS[p].default);
    assert.ok(LLM_MODELS[p].all.includes(LLM_MODELS[p].light));
  }
});
test('o modelo decide a chave', () => {
  const keys = { openai_api_key: 'o', anthropic_api_key: 'a' };
  assert.deepEqual(chooseLLM('claude-opus-5-5', keys), { provider: 'claude', model: 'claude-opus-5-5', apiKey: 'a' });
  assert.deepEqual(chooseLLM('gpt-6-luna', keys), { provider: 'openai', model: 'gpt-6-luna', apiKey: 'o' });
  for (const velho of ['gpt-5.4', null, '']) {
    assert.equal(chooseLLM(velho, keys).model, 'gpt-6.1-terra');
    assert.equal(currentModel(velho), 'gpt-6.1-terra');
  }
  assert.equal(chooseLLM('claude-sonnet-4-6', keys).model, 'claude-sonnet-5-5');
  assert.deepEqual(chooseLLM('gemini-3.5-flash-lite', { ...keys, gemini_api_key: 'g' }), { provider: 'gemini', model: 'gemini-3.5-flash-lite', apiKey: 'g' });
  assert.equal(chooseLLM('gemini-2.5-flash', keys).model, 'gemini-3.8-flash');
  assert.equal(chooseLLM('gemini-3.8-flash', keys).apiKey, null);
  assert.equal(currentModel('gemini-1.5-pro'), 'gemini-3.8-flash');
});
test('os vetores saem da OpenAI quando há chave dela, e do Gemini só sem ela', () => {
  assert.equal(chooseEmbedder({ openai_api_key: 'o', anthropic_api_key: null, gemini_api_key: 'g' }).model, 'text-embedding-3-small');
  assert.deepEqual(chooseEmbedder({ openai_api_key: null, anthropic_api_key: 'a', gemini_api_key: 'g' }), { provider: 'gemini', model: 'gemini-embedding-2', apiKey: 'g' });
  assert.equal(chooseEmbedder({ openai_api_key: null, anthropic_api_key: 'a' }), null);
});

test('o modelo antigo vale até a véspera do desligamento, e depois troca sozinho', () => {
  const keys = { openai_api_key: 'o', anthropic_api_key: null };
  assert.equal(chooseLLM('gpt-4.1', keys, Date.parse('2027-01-12T20:00:00-03:00')).model, 'gpt-4.1');
  assert.equal(chooseLLM('gpt-4.1', keys, Date.parse('2027-01-13T00:01:00-03:00')).model, 'gpt-6.1-terra');
  assert.equal(lightModel('openai', 'gpt-4.1'), 'gpt-4.1-mini');
  assert.equal(lightModel('openai', 'gpt-6.1-terra'), 'gpt-6-luna');
});
