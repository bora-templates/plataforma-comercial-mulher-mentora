// ============================================================================
// process-ai-message de ponta a ponta, só o portão que decide se a IA responde.
// O handler de verdade roda contra o PostgREST de mentira (tests/functions/lib).
//
// Modo de teste da IA: com ai_agent_config.test_mode ligado, só o contato cujo
// número está em test_allowlist passa pelo portão. O resto vai para o
// atendimento humano (human_active + ai_paused), como a IA desligada.
//
// Nos testes do portão, quem passa para na falta da chave da OpenAI. Os testes da
// resposta usam uma OpenAI de mentira (backend.openaiReply).
//
// Como rodar:
//   npm run test:functions:e2e
// ============================================================================

import assert from 'node:assert/strict';
import { cronRequest, loadEdgeHandler, type Row, SCHEMA } from './lib/fake-backend.ts';
import { newScenario, type Scenario } from './lib/scenario.ts';
import { encryptValue } from '../../supabase/functions/_shared/credentials.ts';

const handler = await loadEdgeHandler(
  new URL('../../supabase/functions/process-ai-message/index.ts', import.meta.url).href,
);

function scenarioTest(name: string, fn: (s: Scenario) => Promise<void>): void {
  Deno.test({
    name,
    sanitizeOps: false,
    sanitizeResources: false,
    async fn() {
      const s = await newScenario();
      try {
        await fn(s);
      } finally {
        s.done();
      }
    },
  });
}

function setAgent(s: Scenario, patch: Row): void {
  s.backend.seed('ai_agent_config', {
    id: crypto.randomUUID(), org_id: s.orgId, is_active: true, active_whatsapp: true, active_instagram: true,
    auto_move_leads: false, timezone: 'America/Sao_Paulo', ...patch,
  });
}

// Contato com uma mensagem nova dele, que é o que dispara a função.
function inbound(s: Scenario, opts: { phone?: string | null; channel?: string } = {}): {
  conversationId: string; messageId: string;
} {
  const { conversationId } = s.addLead({
    phone: opts.phone === undefined ? '+5511999990000' : opts.phone,
    lastMessage: null,
    idleHours: 0,
    conversation: { channel: opts.channel ?? 'whatsapp' },
  });
  const messageId = crypto.randomUUID();
  s.backend.seed('messages', {
    id: messageId, org_id: s.orgId, conversation_id: conversationId, direction: 'inbound', sender_type: 'contact',
    content_type: 'text', content: 'Oi, quero saber o preço', is_private_note: false,
    created_at: new Date().toISOString(),
  });
  return { conversationId, messageId };
}

async function run(messageId: string, extra: Row = {}): Promise<{ status: number; body: Row }> {
  const res = await handler(cronRequest('process-ai-message', { message_id: messageId, ...extra }));
  return { status: res.status, body: await res.json() as Row };
}

const conversation = (s: Scenario, id: string): Row =>
  s.backend.rows('conversations').find((c) => c.id === id) as Row;

// Passou pelo portão: a função seguiu e parou na chave da OpenAI que falta.
function passedTheGate(res: { status: number; body: Row }): void {
  assert.equal(res.status, 400, JSON.stringify(res.body));
  assert.match(String(res.body.error), /openai_api_key/);
}

scenarioTest('agente desligado: a conversa vai para o atendimento humano, como antes', async (s) => {
  setAgent(s, { is_active: false });
  const { conversationId, messageId } = inbound(s);
  const res = await run(messageId);
  assert.equal(res.status, 200);
  assert.equal(res.body.skipped, 'ai agent disabled');
  assert.equal(conversation(s, conversationId).status, 'human_active');
  assert.equal(conversation(s, conversationId).ai_paused, true);
});

scenarioTest('modo de teste ligado: contato fora da lista vai para o atendimento humano', async (s) => {
  setAgent(s, { test_mode: true, test_allowlist: ['+55 21 98888-7777'] });
  const { conversationId, messageId } = inbound(s, { phone: '+5511999990000' });
  const res = await run(messageId);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.skipped, 'ai test mode: contact not in allowlist');
  assert.equal(res.body.routed_to_human, true);
  assert.equal(conversation(s, conversationId).status, 'human_active');
  assert.equal(conversation(s, conversationId).ai_paused, true);
});

scenarioTest('modo de teste ligado com lista vazia: ninguém passa', async (s) => {
  setAgent(s, { test_mode: true, test_allowlist: [] });
  const { conversationId, messageId } = inbound(s);
  const res = await run(messageId);
  assert.equal(res.body.skipped, 'ai test mode: contact not in allowlist');
  assert.equal(conversation(s, conversationId).status, 'human_active');
});

scenarioTest('modo de teste ligado: número da lista passa, mesmo sem o nono dígito e sem o 55', async (s) => {
  setAgent(s, { test_mode: true, test_allowlist: ['(11) 9999-0000'] });
  const { conversationId, messageId } = inbound(s, { phone: '+5511999990000' });
  passedTheGate(await run(messageId));
  assert.equal(conversation(s, conversationId).status, 'ai_active');
  assert.equal(conversation(s, conversationId).ai_paused, false);
});

scenarioTest('modo de teste ligado: conversa do Instagram vai para o atendimento humano', async (s) => {
  setAgent(s, { test_mode: true, test_allowlist: ['+5511999990000'] });
  const { conversationId, messageId } = inbound(s, { phone: null, channel: 'instagram' });
  const res = await run(messageId);
  assert.equal(res.body.skipped, 'ai test mode: contact not in allowlist');
  assert.equal(conversation(s, conversationId).status, 'human_active');
});

scenarioTest('modo de teste desligado: todo contato passa, como antes', async (s) => {
  setAgent(s, { test_mode: false, test_allowlist: ['+55 21 98888-7777'] });
  const { conversationId, messageId } = inbound(s, { phone: '+5511999990000' });
  passedTheGate(await run(messageId));
  assert.equal(conversation(s, conversationId).status, 'ai_active');
});

// ---- Leitura da configuração do agente --------------------------------------------

const agentReads = (s: Scenario): string[] =>
  s.backend.restLog.filter((line) => line.startsWith('GET whatsapp_hub.ai_agent_config'));

scenarioTest('banco sem a migration (coluna inexistente): relê sem as colunas e a IA segue sem modo de teste', async (s) => {
  const def = SCHEMA['whatsapp_hub.ai_agent_config'];
  const original = [...def.columns];
  def.columns = original.filter((c) => c !== 'test_mode' && c !== 'test_allowlist');
  try {
    setAgent(s, {});
    const { conversationId, messageId } = inbound(s);
    passedTheGate(await run(messageId));
    assert.equal(agentReads(s).length, 2);
    assert.equal(conversation(s, conversationId).status, 'ai_active');
  } finally {
    def.columns = original;
  }
});

scenarioTest('erro de leitura que não é coluna inexistente: não relê e a conversa vai para o humano', async (s) => {
  setAgent(s, { test_mode: true, test_allowlist: ['+55 21 98888-7777'] });
  s.backend.forcedErrors.push({
    method: 'GET', table: 'ai_agent_config', status: 500, code: '57014', message: 'canceling statement due to statement timeout',
  });
  const { conversationId, messageId } = inbound(s, { phone: '+5511999990000' });
  const res = await run(messageId);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.routed_to_human, true);
  assert.equal(agentReads(s).length, 1);
  assert.equal(conversation(s, conversationId).status, 'human_active');
  assert.equal(conversation(s, conversationId).ai_paused, true);
});

// ---- Resposta da IA -----------------------------------------------------------------

const CURSO: Row = {
  code: 'plano-anual', name: 'Plano Anual', category: 'Completos', product_type: 'produto', price_full: 297, price_promo: 197,
  promo_name: 'Natal', promo_coupon: 'natal26', installments: 12, installment_factor: 0.0998, is_active: true, position: 1,
  checkout_url: 'https://pay.hotmart.com/M1?checkoutMode=10', checkout_url_alt: 'https://pay.hotmart.com/M1?off=x',
  page_url: 'https://site.test/pro', audience: null, description: null, promo_starts_at: null, promo_ends_at: null,
};
const LINK = 'https://pay.hotmart.com/M1?checkoutMode=10&offDiscount=natal26';
// O link enviado leva o código da conversa.
const linkOf = (id: string) => `${LINK}&sck=wa-${id.replace(/-/g, '').slice(0, 12)}`;

async function seller(s: Scenario, reply: (b: Row) => string | Response | Promise<string | Response>, patch: Row = {}): Promise<void> {
  setAgent(s, { system_prompt: 'Venda.\n{catalogo}', reply_delay_seconds: 0, ...patch });
  s.backend.seed('products', { id: crypto.randomUUID(), org_id: s.orgId, ...CURSO });
  s.backend.seed('public.org_settings', { org_id: s.orgId, key: 'openai_api_key', value_encrypted: await encryptValue('sk-teste') });
  s.backend.openaiReply = reply;
}

function say(s: Scenario, conversationId: string, content: string | null, patch: Row = {}): string {
  const id = crypto.randomUUID();
  s.backend.seed('messages', {
    id, org_id: s.orgId, conversation_id: conversationId, direction: 'inbound', sender_type: 'contact',
    content_type: 'text', content, is_private_note: false, created_at: new Date(Date.now() + 5).toISOString(), ...patch,
  });
  return id;
}

const sent = (s: Scenario, conversationId: string): string[] =>
  s.backend.rows('messages').filter((m) => m.conversation_id === conversationId && m.direction === 'outbound').map((m) => String(m.content));
const userPrompt = (body: Row): string => String((body.messages as Row[])[1].content);

scenarioTest('vende com o preço do catálogo e o marcador vira o link com o cupom', async (s) => {
  await seller(s, () => 'Sai por R$ 197,00 à vista: [LINK:plano-anual]');
  const { conversationId, messageId } = inbound(s);
  const res = await run(messageId);
  assert.equal(res.body.ok, true, JSON.stringify(res.body));
  assert.deepEqual(sent(s, conversationId), ['Sai por R$ 197,00 à vista', linkOf(conversationId)]);
  assert.match(String((s.backend.openaiChats[0].messages as Row[])[0].content), /de R\$ 297,00 por R\$ 197,00/);
});

scenarioTest('mensagens seguidas: só a última responde, com todas as falas juntas', async (s) => {
  await seller(s, () => 'Oi!');
  const { conversationId, messageId } = inbound(s);
  const second = say(s, conversationId, 'do PRO');
  assert.equal((await run(messageId)).body.skipped, 'superseded by a newer message');
  assert.equal((await run(second)).body.ok, true);
  assert.equal(sent(s, conversationId).length, 1);
  assert.match(userPrompt(s.backend.openaiChats[0]), /"Oi, quero saber o preço\ndo PRO"/);
});

scenarioTest('mensagem nova enquanto o modelo escreve: a resposta velha não sai', async (s) => {
  const { conversationId, messageId } = inbound(s);
  await seller(s, () => {
    say(s, conversationId, 'espera, é pra VIP');
    return 'Resposta velha';
  });
  assert.equal((await run(messageId)).body.skipped, 'superseded while writing');
  assert.deepEqual(sent(s, conversationId), []);
});

scenarioTest('link e preço inventados: refaz uma vez e manda a certa', async (s) => {
  let n = 0;
  await seller(s, () => (n++ === 0 ? 'Faço por R$ 99,00: https://pay.hotmart.com/FALSO' : 'Aqui: [LINK:plano-anual]'));
  const { conversationId, messageId } = inbound(s);
  const res = await run(messageId);
  assert.equal((res.body.corrected as string[]).length, 2);
  assert.match(userPrompt(s.backend.openaiChats[1]), /resposta anterior foi recusada/);
  assert.deepEqual(sent(s, conversationId), ['Aqui', linkOf(conversationId)]);
});

scenarioTest('preço inventado duas vezes: não sai e a conversa vai para a equipe', async (s) => {
  await seller(s, () => 'Faço por R$ 99,00');
  const { conversationId, messageId } = inbound(s);
  await run(messageId);
  assert.doesNotMatch(sent(s, conversationId)[0], /99/);
  assert.equal(conversation(s, conversationId).ai_paused, true);
  assert.ok(conversation(s, conversationId).handoff_at, 'o repasse da IA fica marcado para a fila e o aviso');
});

scenarioTest('modelo fora do ar uma vez: tenta de novo e responde', async (s) => {
  let n = 0;
  await seller(s, () => (n++ === 0 ? new Response('rate limit', { status: 429 }) : 'Oi!'));
  const { conversationId, messageId } = inbound(s);
  await run(messageId);
  assert.deepEqual(sent(s, conversationId), ['Oi!']);
});

scenarioTest('chave recusada: avisa o contato uma vez, notifica a equipe e não pausa a IA', async (s) => {
  await seller(s, () => new Response('invalid key', { status: 401 }));
  s.backend.seed('app_users', { user_id: crypto.randomUUID(), org_id: s.orgId, role: 'admin' });
  const { conversationId, messageId } = inbound(s);
  await run(messageId);
  assert.equal(s.backend.openaiChats.length, 1, 'não insiste com chave inválida');
  assert.match(sent(s, conversationId)[0], /instabilidade/);
  assert.equal(s.backend.rows('notifications').length, 1);
  assert.equal(conversation(s, conversationId).ai_paused, false);
  await run(say(s, conversationId, 'oi?', { created_at: new Date(Date.now() + 5000).toISOString() }));
  assert.equal(sent(s, conversationId).length, 1, 'não repete o aviso');
});

scenarioTest('equipe assume durante a resposta: a IA fica quieta', async (s) => {
  const { conversationId, messageId } = inbound(s);
  await seller(s, () => {
    Object.assign(conversation(s, conversationId), { status: 'human_active', ai_paused: true });
    return 'Oi!';
  });
  await run(messageId);
  assert.deepEqual(sent(s, conversationId), []);
});

scenarioTest('conversa encerrada: a pessoa volta e a IA atende', async (s) => {
  await seller(s, () => 'Oi de novo!');
  const { conversationId, messageId } = inbound(s);
  Object.assign(conversation(s, conversationId), { status: 'closed' });
  await run(messageId);
  assert.equal(conversation(s, conversationId).status, 'ai_active');
  assert.deepEqual(sent(s, conversationId), ['Oi de novo!']);
});

scenarioTest('#limpar apaga a conversa só para número da lista com o modo de teste ligado', async (s) => {
  await seller(s, () => 'Oi!', { test_mode: true, test_allowlist: ['+5511999990000'] });
  const { conversationId } = inbound(s, { phone: '+5511999990000' });
  Object.assign(conversation(s, conversationId), { status: 'human_active', ai_paused: true });
  assert.equal((await run(say(s, conversationId, ' #LIMPAR '))).body.test_reset, true);
  assert.equal(s.backend.rows('messages').filter((m) => m.conversation_id === conversationId).length, 0);
  assert.equal(conversation(s, conversationId).ai_paused, false);
});

scenarioTest('#limpar fora do modo de teste é mensagem comum', async (s) => {
  await seller(s, () => 'Como assim?');
  const { conversationId } = inbound(s);
  await run(say(s, conversationId, '#limpar'));
  assert.deepEqual(sent(s, conversationId), ['Como assim?']);
});

scenarioTest('mídia já enviada aparece no histórico, e o marcador manda a imagem', async (s) => {
  await seller(s, () => 'Olha esse:\n[MEDIA:depoimento]');
  s.backend.seed('ai_agent_media', {
    id: crypto.randomUUID(), org_id: s.orgId, label: 'depoimento', media_url: 'https://img.test/a.jpg', content_type: 'image', usage_note: 'PRO',
  });
  const { conversationId, messageId } = inbound(s);
  const res = await run(messageId);
  assert.equal(res.body.media_sent, 1, JSON.stringify(res.body));
  await run(say(s, conversationId, 'legal', { created_at: new Date(Date.now() + 5000).toISOString() }));
  assert.match(userPrompt(s.backend.openaiChats[1]), /enviou a mídia "depoimento"/);
});

scenarioTest('promessa de confirmar com a equipe avisa os admins sem pausar a IA', async (s) => {
  await seller(s, () => 'Boa pergunta! Vou confirmar isso com a equipe e te respondo aqui.');
  s.backend.seed('app_users', { user_id: crypto.randomUUID(), org_id: s.orgId, role: 'admin' });
  const { conversationId, messageId } = inbound(s);
  await run(messageId);
  assert.equal(s.backend.rows('notifications').length, 1);
  assert.equal(conversation(s, conversationId).ai_paused, false);
});

scenarioTest('depoimento já enviado não sai de novo, e a situação da venda chega pronta', async (s) => {
  await seller(s, () => 'Olha: R$ 197,00 [LINK:plano-anual]\n[MEDIA:depoimento]', { system_prompt: '{situacao}|{midias_disponiveis}|{catalogo}' });
  s.backend.seed('ai_agent_media', {
    id: crypto.randomUUID(), org_id: s.orgId, label: 'depoimento', media_url: 'https://img.test/a.jpg', content_type: 'image', usage_note: 'PRO',
  });
  const { conversationId, messageId } = inbound(s);
  await run(messageId);
  const second = await run(say(s, conversationId, 'legal', { created_at: new Date(Date.now() + 5000).toISOString() }));
  assert.equal(second.body.media_sent, 0);
  const system = String((s.backend.openaiChats[1].messages as Row[])[0].content);
  assert.match(system, /já informou preço.*já enviou link.*já enviou depoimento/);
  assert.doesNotMatch(system, /MEDIA:depoimento/);
});

// ---- As três IAs --------------------------------------------------------------------

async function withClaude(s: Scenario, reply: (b: Row) => string | Response | Promise<string | Response>, model = 'claude-sonnet-5-5'): Promise<void> {
  setAgent(s, { system_prompt: 'Venda.', reply_delay_seconds: 0, model });
  s.backend.seed('public.org_settings', { org_id: s.orgId, key: 'anthropic_api_key', value_encrypted: await encryptValue('sk-ant-teste') });
  s.backend.openaiReply = reply;
}
const image = (s: Scenario) => {
  const real = globalThis.fetch;
  globalThis.fetch = ((r: RequestInfo | URL, i?: RequestInit) => String(r instanceof Request ? r.url : r).startsWith('https://img.test/')
    ? Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } })) : real(r, i)) as typeof fetch;
  return () => { globalThis.fetch = real; };
};

scenarioTest('Claude responde sozinho, sem chave da OpenAI, e busca na base por palavras', async (s) => {
  await withClaude(s, () => 'Oi! Aqui é do time.');
  s.backend.knowledge.knowledge_search_palavras = [{ content: 'Entregamos em 5 dias.', knowledge_base_id: 'kb1', nota: 0.1 }];
  const { conversationId, messageId } = inbound(s);
  const res = await run(messageId);
  assert.equal(res.body.ok, true, JSON.stringify(res.body));
  assert.deepEqual(sent(s, conversationId), ['Oi! Aqui é do time.']);
  const [chat] = s.backend.openaiChats;
  assert.deepEqual([chat.provider, chat.model], ['claude', 'claude-sonnet-5-5']);
  assert.match(userPrompt(chat), /Entregamos em 5 dias/);
  assert.equal(s.backend.openaiChats.some((c) => c.provider === 'openai'), false);
});

scenarioTest('Claude lê a imagem com o modelo econômico', async (s) => {
  await withClaude(s, (b) => (b.model === 'claude-haiku-5-5' ? 'Um comprovante.' : 'Recebi!'));
  const back = image(s);
  try {
    const { conversationId } = inbound(s);
    await run(say(s, conversationId, null, { content_type: 'image', media_url: 'https://img.test/b.jpg' }));
    const [eye, answer] = s.backend.openaiChats;
    const [block] = ((eye.raw as Row).messages as Row[])[0].content as Row[];
    assert.deepEqual([eye.model, block.type, (block.source as Row).media_type], ['claude-haiku-5-5', 'image', 'image/jpeg']);
    assert.match(userPrompt(answer), /\[imagem\] Um comprovante/);
    assert.deepEqual(sent(s, conversationId), ['Recebi!']);
  } finally { back(); }
});

async function withGemini(s: Scenario, reply: (b: Row) => string | Response | Promise<string | Response>, model = 'gemini-3.8-flash'): Promise<void> {
  setAgent(s, { system_prompt: 'Atenda.', reply_delay_seconds: 0, model });
  s.backend.seed('public.org_settings', { org_id: s.orgId, key: 'gemini_api_key', value_encrypted: await encryptValue('chave-do-gemini-de-teste') });
  s.backend.openaiReply = reply;
}

scenarioTest('Gemini responde sozinho e busca na base por significado com o vetor dele', async (s) => {
  await withGemini(s, () => 'Oi! Aqui é do escritório.');
  s.backend.knowledge.knowledge_search = [{ content: 'O DAS vence no dia 20.', knowledge_base_id: 'kb1', similarity: 0.8 }];
  const { conversationId, messageId } = inbound(s);
  const res = await run(messageId);
  assert.equal(res.body.ok, true, JSON.stringify(res.body));
  assert.deepEqual(sent(s, conversationId), ['Oi! Aqui é do escritório.']);
  const [chat] = s.backend.openaiChats;
  assert.deepEqual([chat.provider, chat.model], ['gemini', 'gemini-3.8-flash']);
  assert.match(userPrompt(chat), /O DAS vence no dia 20/);
  assert.equal(s.backend.openaiChats.some((c) => c.provider !== 'gemini'), false);
  // A pergunta vira vetor no Gemini, com o prefixo de pergunta e 1536 números.
  const [embed] = s.backend.geminiEmbeds;
  assert.equal(embed.model, 'models/gemini-embedding-2');
  assert.equal(embed.output_dimensionality, 1536);
  assert.match(String((((embed.content as Row).parts as Row[])[0]).text), /^task: search result \| query: /);
  // A busca só olha os trechos gerados pelo mesmo modelo.
  const busca = s.backend.rpcCalls.find((c) => c.fn === 'knowledge_search')!;
  assert.equal(busca.args.p_embedding_model, 'gemini-embedding-2');
  const palavras = s.backend.rpcCalls.find((c) => c.fn === 'knowledge_search_palavras')!;
  assert.deepEqual([palavras.args.p_so_sem_vetor, palavras.args.p_modelo_atual], [true, 'gemini-embedding-2']);
});

scenarioTest('Gemini lê a imagem com o modelo econômico, no formato dele', async (s) => {
  await withGemini(s, (b) => (b.model === 'gemini-3.5-flash-lite' ? 'Uma guia.' : 'Recebi!'));
  const back = image(s);
  try {
    const { conversationId } = inbound(s);
    await run(say(s, conversationId, null, { content_type: 'image', media_url: 'https://img.test/b.jpg' }));
    const [eye, answer] = s.backend.openaiChats;
    const raw = eye.raw as Row;
    const [block, texto] = raw.input as Row[];
    assert.deepEqual([eye.model, block.type, block.mime_type, texto.type], ['gemini-3.5-flash-lite', 'image', 'image/jpeg', 'text']);
    assert.equal(typeof block.data, 'string');
    assert.deepEqual(raw.generation_config, { max_output_tokens: 16000, thinking_level: 'low' });
    assert.match(userPrompt(answer), /\[imagem\] Uma guia/);
    assert.deepEqual(sent(s, conversationId), ['Recebi!']);
  } finally { back(); }
});

scenarioTest('Gemini escolhido sem a chave dele: diz qual falta, mesmo com a da OpenAI salva', async (s) => {
  await seller(s, () => 'Oi!', { model: 'gemini-3.5-flash-lite' });
  const res = await run(inbound(s).messageId);
  assert.equal(res.status, 400);
  assert.match(String(res.body.error), /gemini_api_key/);
});

scenarioTest('OpenAI lê a imagem no formato dela', async (s) => {
  await seller(s, (b) => (b.model === 'gpt-6-luna' ? 'Uma foto.' : 'Vi sim!'));
  const back = image(s);
  try {
    const { conversationId } = inbound(s);
    await run(say(s, conversationId, null, { content_type: 'image', media_url: 'https://img.test/b.jpg' }));
    const block = (((s.backend.openaiChats[0].raw as Row).input as Row[])[0].content as Row[])[0];
    assert.equal(block.type, 'input_image');
    assert.match(String(block.image_url), /^data:image\/jpeg;base64,/);
    assert.deepEqual(sent(s, conversationId), ['Vi sim!']);
  } finally { back(); }
});

scenarioTest('Claude escolhido sem a chave dele: diz qual falta, mesmo com a da OpenAI salva', async (s) => {
  await seller(s, () => 'Oi!', { model: 'claude-opus-5-5' });
  const res = await run(inbound(s).messageId);
  assert.equal(res.status, 400);
  assert.match(String(res.body.error), /anthropic_api_key/);
});

scenarioTest('recusa do filtro da Anthropic não vira resposta vazia: avisa e chama a equipe', async (s) => {
  await withClaude(s, () => Response.json({ stop_reason: 'refusal', content: [] }));
  s.backend.seed('app_users', { user_id: crypto.randomUUID(), org_id: s.orgId, role: 'admin' });
  const { conversationId, messageId } = inbound(s);
  await run(messageId);
  assert.match(sent(s, conversationId)[0], /instabilidade/);
  assert.equal(s.backend.rows('notifications').length, 1);
});

scenarioTest('modelo que saiu de linha vira o atual do mesmo provedor', async (s) => {
  await seller(s, () => 'Oi!', { model: 'gpt-5.4' });
  await run(inbound(s).messageId);
  assert.equal(s.backend.openaiChats[0].model, 'gpt-6.1-terra');
});

scenarioTest('simular outro modelo: grava a resposta e não envia nem mexe na conversa', async (s) => {
  await seller(s, () => 'Resposta do modelo novo.');
  const { conversationId, messageId } = inbound(s);
  const antes = JSON.stringify(conversation(s, conversationId));
  const res = await run(messageId, { simular: { modelo: 'gpt-6-luna', rodada: 'r1' } });
  assert.equal(res.body.simulated, true, JSON.stringify(res.body));
  assert.deepEqual(sent(s, conversationId), []);
  assert.equal(JSON.stringify(conversation(s, conversationId)), antes);
  const [linha] = s.backend.rows('ai_simulations');
  assert.deepEqual([linha.model, linha.reply, linha.run], ['gpt-6-luna', 'Resposta do modelo novo.', 'r1']);
  assert.equal(s.backend.openaiChats.length, 1);
});
