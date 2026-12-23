// ============================================================================
// process-ai-message
// ----------------------------------------------------------------------------
// Fired by the whatsapp_hub._on_inbound_message trigger every time a contact
// sends a message. The flow:
//
//   1. Load the message + conversation + agent config (singleton).
//   2. Bail if the AI should not answer (conversation.ai_paused, agent
//      config inactive, conversation closed, non-text content).
//   3. Busca na base de conhecimento: por significado com a chave da OpenAI ou do Gemini, por
//      palavras sem ela.
//   4. Build a system + user prompt with system_prompt + RAG + chat history.
//   5. Chama a IA escolhida (OpenAI, Anthropic ou Gemini).
//   6. POST the reply to Meta's session-messages endpoint.
//   7. Insert an outbound row with sender_type='ai' + meta_status.
//
// Antes de responder, espera reply_delay_seconds e só segue se esta ainda for a
// última mensagem do contato: quem escreve em várias mensagens recebe uma
// resposta só. Falha do modelo tenta de novo e, se persistir, manda um aviso
// curto ao contato e notifica a equipe.
// ============================================================================

import { type PurchaseRow, purchaseSituation } from '../_shared/hotmart.ts';
import { getAdminClient } from '../_shared/supabase-admin.ts';
import { loadAppCredentials } from '../_shared/tenant-credentials.ts';
import { bytesToBase64, callLLM, chooseEmbedder, chooseLLM, embedTexts, isLegacyModel, keyNameOf, lightModel, type LLMChoice, type LLMProvider, type LLMUsage } from '../_shared/llm.ts';
import { jsonResponse, preflight } from '../_shared/cors.ts';
import { requireServiceRole } from '../_shared/auth.ts';
import { stagesAhead, type FunnelStage } from '../_shared/funnel-stages.ts';
import { fetchInboundMedia } from '../_shared/inbound-media.ts';
import { sendInboxWithResolve } from '../_shared/inbox-delivery.ts';
import { buildScheduleVars } from '../_shared/schedule.ts';
import { aiTestModeAllows } from '../_shared/ai-test-mode.ts';
import { cleanReplyOpening, namesInUse } from '../_shared/reply-opening.ts';
import { acknowledgmentNeedsNoReply } from '../_shared/acknowledgment.ts';
import {
  type CatalogProduct, currentPrice, foreignLinks, linkedProduct, renderCatalog, resolveLinkMarkers, unknownPrices,
  hasPaymentLink, splitPaymentLinks, tagPaymentLink, wrongProductMarkers,
} from '../_shared/sales-catalog.ts';

const TOP_K = 6;
const MIN_SIMILARITY = 0.25; // abaixo disso o trecho não tem a ver com a pergunta
const HISTORY_LIMIT = 40;
const DEFAULT_REPLY_DELAY_S = 12;
const MEDIA_WAIT_MS = 25_000; // quanto espera o áudio virar texto
const LLM_RETRY_WAITS_MS = [1_500, 6_000];
const AI_FAILURE_TEXT =
  'Opa, deu uma instabilidade aqui e não consegui te responder agora. Já avisei a equipe e te retorno por aqui, tá?';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface MessageRow {
  id: string;
  conversation_id: string;
  direction: 'inbound' | 'outbound';
  sender_type: 'contact' | 'ai' | 'operator' | 'system';
  content_type: string;
  content: string | null;
  media_url: string | null;
  is_private_note: boolean;
  created_at: string;
}

interface ConversationRow {
  id: string;
  org_id: string;
  contact_id: string;
  status: 'ai_active' | 'human_active' | 'closed';
  ai_paused: boolean;
  channel: string | null;
  channel_id?: string | null;
  zernio_conversation_id: string | null;
  zernio_account_id?: string | null;
  provider?: string | null;
}

interface AgentConfig {
  system_prompt: string | null;
  is_active: boolean;
  active_whatsapp: boolean;
  active_instagram: boolean;
  auto_move_leads: boolean;
  model: string | null;
  // Modo de teste (20261028120000): ausentes em instalação sem a migration.
  test_mode?: boolean | null;
  test_allowlist?: string[] | null;
  // Espera antes de responder (20261215120000).
  reply_delay_seconds?: number | null;
  timezone: string | null;
  variables: Record<string, string> | null;
}

// Módulo 8 — parâmetros do movimento automático de estágio pela IA.
const AUTO_MOVE_MIN_CONFIDENCE = 0.7;         // só move com sinal claro

// ---------------------------------------------------------------------------
// Visão: descreve uma imagem recebida em texto (pt-BR), para a IA "entender".
// Usa o modelo econômico da IA escolhida. Baixa os bytes, porque a media_url pode
// não ser pública.
// ---------------------------------------------------------------------------
async function describeImage(llm: LLMChoice, imageUrl: string, zernioApiKey: string | null): Promise<string> {
  const imgRes = await fetchInboundMedia(imageUrl, zernioApiKey);
  if (!imgRes.ok) throw new Error(`download imagem ${imgRes.status}`);
  const { content } = await callLLM({
    provider: llm.provider,
    apiKey: llm.apiKey!,
    model: isLegacyModel(llm.model) ? 'gpt-4o-mini' : lightModel(llm.provider),
    maxTokens: 350,
    file: { mime: (imgRes.headers.get('content-type') ?? 'image/jpeg').split(';')[0].trim().replace('image/jpg', 'image/jpeg'), base64: bytesToBase64(new Uint8Array(await imgRes.arrayBuffer())) },
    userPrompt: 'Descreva esta imagem em português do Brasil, de forma objetiva. Se houver texto na imagem, transcreva-o integralmente. Máximo 4 frases.',
  });
  if (!content.trim()) throw new Error('visão retornou vazio');
  return `[imagem] ${content.trim()}`;
}

function parseJsonLoose(raw: string): Record<string, unknown> | null {
  const cleaned = raw.replace(/```json/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

interface AutoMoveDeps {
  provider: LLMProvider;
  apiKey: string;
  model?: string;
  orgId: string;
  contactId: string;
  transcript: string;
}

// Avalia se o lead avançou de estágio no funil comercial e, com sinal claro,
// move o deal e registra em lead_stage_history (moved_by='ia'). Respeita
// só leva para a frente e só considera estágios COM ai_criteria. Nunca lança — falhas viram
// { moved:false }.
async function maybeAutoMoveLead(
  admin: ReturnType<typeof getAdminClient>,
  d: AutoMoveDeps,
): Promise<{ moved: boolean; skipped?: string; to?: string; reason?: string }> {
  // 1. Deal aberto no funil comercial deste contato.
  const { data: dealRows } = await admin
    .from('deals')
    .select('id, stage_id, pipeline_id, pipelines:pipeline_id(kind)')
    .eq('org_id', d.orgId)
    .eq('contact_id', d.contactId)
    .eq('status', 'open')
    .order('updated_at', { ascending: false });
  const deal = ((dealRows ?? []) as Array<{
    id: string; stage_id: string | null; pipeline_id: string | null; pipelines: { kind?: string } | null;
  }>).find((x) => (x.pipelines?.kind ?? 'comercial') === 'comercial');
  if (!deal || !deal.pipeline_id) return { moved: false, skipped: 'no open commercial deal' };

  // 2. Estágios do funil; candidatos são os que têm ai_criteria.
  const { data: stageRows } = await admin
    .from('stages')
    .select('id, name, position, is_won, is_lost, ai_criteria')
    .eq('pipeline_id', deal.pipeline_id)
    .order('position');
  const stages = (stageRows ?? []) as FunnelStage[];
  // Com a Hotmart ou a Eduzz confirmando vendas, "paguei" na conversa não fecha o card.
  const { data: confirmed } = await admin.from('hotmart_events').select('id')
    .eq('org_id', d.orgId).eq('result', 'venda').limit(1);
  const salesConfirmed = Boolean(confirmed?.length);
  const candidates = stagesAhead(stages, deal.stage_id).filter((s) => !(salesConfirmed && s.is_won));
  if (candidates.length === 0) return { moved: false, skipped: 'no ai_criteria on stages' };

  // 3. Classificação via LLM (JSON estrito).
  const currentStage = stages.find((s) => s.id === deal.stage_id);
  const stageList = candidates.map((s) => `- id=${s.id} | ${s.name}: ${s.ai_criteria}`).join('\n');
  const sys =
    'Você classifica em qual estágio de funil um lead está, a partir da conversa. ' +
    'Responda SOMENTE com JSON válido, sem texto fora do JSON.';
  const user =
    `Estágio atual do lead: ${currentStage?.name ?? 'desconhecido'} (id=${deal.stage_id ?? 'null'}).\n\n` +
    `Estágios candidatos (escolha só entre estes ids):\n${stageList}\n\n` +
    `Conversa (cronológica):\n${d.transcript}\n\n` +
    `Regras: escolha o estágio cujo critério esteja CLARAMENTE satisfeito pela conversa. ` +
    `Se ambíguo ou sem sinal claro, NÃO mova (retorne stage_id null). Nunca invente ids.\n` +
    `Responda JSON: {"stage_id": "<id ou null>", "confidence": <0..1>, "reason": "<motivo curto>"}`;

  let content: string;
  try {
    const res = await callLLM({
      provider: d.provider, apiKey: d.apiKey, model: d.model,
      systemPrompt: sys, userPrompt: user,
    });
    content = res.content;
  } catch (err) {
    return { moved: false, skipped: `llm: ${err instanceof Error ? err.message : String(err)}` };
  }

  const parsed = parseJsonLoose(content);
  if (!parsed) return { moved: false, skipped: 'parse' };
  const stageId = typeof parsed.stage_id === 'string' ? parsed.stage_id : null;
  const confidence = typeof parsed.confidence === 'number' ? parsed.confidence : 0;
  const reason = typeof parsed.reason === 'string' ? parsed.reason : '';
  if (!stageId || stageId === deal.stage_id) return { moved: false, skipped: 'no change' };
  if (!candidates.some((s) => s.id === stageId)) return { moved: false, skipped: 'invalid stage id' };
  if (confidence < AUTO_MOVE_MIN_CONFIDENCE) return { moved: false, skipped: `low confidence ${confidence}` };

  // 4. Move o deal + registra no histórico. status acompanha estágio ganho/perdido.
  const target = stages.find((s) => s.id === stageId)!;
  const nextStatus = target.is_won ? 'won' : target.is_lost ? 'lost' : 'open';
  await admin.from('deals').update({ stage_id: stageId, status: nextStatus, ...(nextStatus === 'lost' && reason ? { lost_reason: reason.slice(0, 200) } : {}) }).eq('id', deal.id);
  await admin.from('lead_stage_history').insert({
    org_id: d.orgId,
    deal_id: deal.id,
    from_stage_id: deal.stage_id,
    to_stage_id: stageId,
    moved_by: 'ia',
    reason: reason.slice(0, 300),
  });
  return { moved: true, to: stageId, reason };
}

// Grava no card o produto de que a pessoa está falando, com o valor de hoje, para
// o funil mostrar produto e valor. Card com produto só muda quando a IA manda o link
// de pagamento de outro: é o sinal mais claro do que a pessoa quer. Nunca lança.
async function maybeSetDealCourse(
  admin: ReturnType<typeof getAdminClient>,
  d: AutoMoveDeps & { now: Date; sentText: string },
): Promise<{ set: boolean; skipped?: string; code?: string }> {
  const { data: dealRows } = await admin
    .from('deals')
    .select('id, pipelines:pipeline_id(kind), deal_products(product_id)')
    .eq('org_id', d.orgId)
    .eq('contact_id', d.contactId)
    .eq('status', 'open')
    .order('updated_at', { ascending: false });
  const deal = ((dealRows ?? []) as Array<{ id: string; pipelines: { kind?: string } | null; deal_products: unknown[] | null }>)
    .find((x) => (x.pipelines?.kind ?? 'comercial') === 'comercial');
  if (!deal) return { set: false, skipped: 'no open commercial deal' };
  const current = ((deal.deal_products ?? []) as Array<{ product_id: string }>).map((x) => x.product_id);
  if (current.length && !hasPaymentLink(d.sentText)) return { set: false, skipped: 'already has course' };

  const { data: rows } = await admin
    .from('products')
    .select('id, code, name, price_full, price_promo, promo_starts_at, promo_ends_at, is_active, checkout_url, checkout_url_alt')
    .eq('org_id', d.orgId)
    .eq('is_active', true);
  const products = ((rows ?? []) as Array<CatalogProduct & { id: string }>).filter((p) => p.code?.trim());
  if (!products.length) return { set: false, skipped: 'no products' };

  const save = async (product: CatalogProduct & { id: string }) => {
    const value = currentPrice(product, d.now) ?? 0;
    if (current.length) await admin.from('deal_products').delete().eq('deal_id', deal.id);
    const { error } = await admin.from('deal_products').insert({ deal_id: deal.id, product_id: product.id, value, quantity: 1 });
    if (error) return { set: false, skipped: `insert: ${error.message}` };
    await admin.from('deals').update({ value }).eq('id', deal.id);
    return { set: true, code: product.code! };
  };
  const linked = linkedProduct(d.sentText, products);
  if (linked && !(current.length === 1 && current[0] === linked.id)) return await save(linked);
  if (current.length) return { set: false, skipped: 'already has course' };

  const lista = products.map((p) => `- ${p.code} | ${p.name}`).join('\n');
  const sys = 'Você identifica qual produto ou serviço uma pessoa quer comprar, a partir da conversa. Responda SOMENTE com JSON válido.';
  const user =
    `Produtos (código | nome):\n${lista}\n\nConversa (cronológica):\n${d.transcript}\n\n` +
    'Regras: escolha um produto só quando a conversa deixar claro qual é (a pessoa disse qual quer, ' +
    'ou o assistente já ofereceu preço ou link de um deles). Se estiver em dúvida entre dois, retorne null. Nunca invente códigos.\n' +
    'Responda JSON: {"codigo": "<codigo ou null>", "confidence": <0..1>}';
  let content: string;
  try {
    const res = await callLLM({
      provider: d.provider, apiKey: d.apiKey, model: d.model,
      systemPrompt: sys, userPrompt: user,
    });
    content = res.content;
  } catch (err) {
    return { set: false, skipped: `llm: ${err instanceof Error ? err.message : String(err)}` };
  }
  const parsed = parseJsonLoose(content);
  const code = typeof parsed?.codigo === 'string' ? parsed.codigo.trim().toLowerCase() : null;
  const confidence = typeof parsed?.confidence === 'number' ? parsed.confidence : 0;
  const product = code ? products.find((p) => p.code!.trim().toLowerCase() === code) : undefined;
  if (!product) return { set: false, skipped: 'no clear course' };
  if (confidence < AUTO_MOVE_MIN_CONFIDENCE) return { set: false, skipped: `low confidence ${confidence}` };

  return await save(product);
}

// Substitui {chave} pelos valores das variáveis do agente. Chaves desconhecidas
// ficam intactas (para não quebrar texto que use {} por outros motivos).
function applyVariables(prompt: string, vars: Record<string, string> | null): string {
  if (!vars) return prompt;
  return prompt.replace(/\{([a-z0-9_]+)\}/gi, (whole, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key] ?? '') : whole,
  );
}

// Detecta o marcador [HANDOFF] (linha própria, case-insensitive) e devolve o
// texto sem ele. A ferramenta nunca envia "[HANDOFF]" ao contato.
function extractHandoff(reply: string): { text: string; handoff: boolean } {
  const handoff = /(^|\n)\s*\[handoff\]\s*(\n|$)/i.test(reply);
  const text = reply.replace(/(^|\n)\s*\[handoff\]\s*(?=\n|$)/gi, '').trim();
  return { text, handoff };
}

// [MOTIVO_REEMBOLSO: ...] (linha própria): o motivo que a pessoa deu ao pedir
// reembolso. Vai para refund_requests e nunca para o contato.
function extractRefundReason(reply: string): { text: string; reason: string | null } {
  let reason: string | null = null;
  // Tira o marcador mesmo no meio da frase: ele nunca pode chegar ao contato.
  const text = reply.replace(/[ \t]*\[motivo_reembolso:\s*([^\]\n]*)\][ \t]*/gi, (_m, r: string) => {
    reason = r.trim().slice(0, 300) || reason;
    return '';
  }).replace(/\n{3,}/g, '\n\n').trim();
  return { text, reason };
}

// Detecta marcadores [MEDIA:rotulo] (case-insensitive) e devolve o texto sem
// eles + a lista de rótulos. A ferramenta envia as mídias correspondentes.
function extractMedia(reply: string): { text: string; labels: string[] } {
  const labels: string[] = [];
  const text = reply
    .replace(/\[media:\s*([a-z0-9_-]+)\s*\]/gi, (_w, label: string) => {
      labels.push(String(label).toLowerCase());
      return '';
    })
    .replace(/[ \t]+\n/g, '\n')
    .trim();
  return { text, labels };
}

// Áudio ou imagem que ainda não virou texto.
const pendingMedia = (m: MessageRow): boolean =>
  ['audio', 'image'].includes(m.content_type) && !m.content && Boolean(m.media_url);

const speakerOf = (m: MessageRow): string =>
  m.sender_type === 'contact'
    ? 'Cliente'
    : m.sender_type === 'ai'
      ? 'Assistente'
      : m.sender_type === 'operator'
        ? 'Atendente humano'
        : 'Sistema';

// Texto de uma mensagem no histórico. Mídia que a IA mandou não tem texto: sem
// isto ela não sabe que já enviou e manda de novo.
function historyText(m: MessageRow, mediaLabelByUrl: Map<string, string>): string | null {
  if (m.content) return m.content;
  if (m.direction === 'outbound' && m.media_url) {
    const label = mediaLabelByUrl.get(m.media_url);
    return label ? `(enviou a mídia "${label}")` : '(enviou uma mídia)';
  }
  return null;
}

// As mensagens do contato depois da nossa última fala são a "mensagem atual". O
// resto é histórico, sem repetir.
function splitBurst(rows: MessageRow[]): { past: MessageRow[]; burst: MessageRow[] } {
  const visible = rows.filter((m) => !m.is_private_note);
  let cut = visible.length;
  while (cut > 0 && visible[cut - 1].direction === 'inbound') cut--;
  return { past: visible.slice(0, cut), burst: visible.slice(cut) };
}

const PROMISED_CHECK = /\b(confirm|verific|chec|consult|pergunt)\w*\b[^.!?\n]{0,60}\b(equipe|time|professor)\b/i;

// Em que ponto da venda a conversa está, lido do que já foi enviado. Calculado
// aqui porque o modelo erra quando precisa deduzir isso do histórico.
function saleSituation(past: MessageRow[]): string {
  const ours = past.filter((m) => m.direction === 'outbound');
  if (!ours.length) return 'Primeira mensagem desta pessoa. Você ainda não se apresentou.';
  const said = ours.map((m) => m.content ?? '').join('\n');
  return [
    'Você já se apresentou: não se apresente de novo.',
    /R\$\s?\d/.test(said) ? 'Você já informou preço.' : 'Você ainda não informou preço.',
    /https?:\/\/pay\./.test(said) ? 'Você já enviou link de pagamento.' : 'Você ainda não enviou link de pagamento.',
    ours.some((m) => m.media_url) ? 'Você já enviou depoimento.' : 'Você ainda não enviou depoimento.',
  ].join(' ');
}

function buildUserPrompt(pastText: string, ragChunks: string[], inbound: string, correction = ''): string {
  return [
    `Histórico da conversa (cronológico):\n${pastText || '(esta é a primeira mensagem do cliente)'}`,
    ragChunks.length
      ? `\nTrechos da base de conhecimento (use só se responderem à pergunta; cada um diz de que documento veio):\n${ragChunks.map((c, i) => `(${i + 1}) ${c}`).join('\n\n')}`
      : '',
    `\nMensagem atual do cliente:\n"${inbound}"`,
    '\nEscreva somente a próxima mensagem do atendimento, em português brasileiro, seguindo as suas instruções.',
    correction ? `\nATENÇÃO, sua resposta anterior foi recusada: ${correction}` : '',
  ].filter(Boolean).join('\n');
}

// Chama o modelo com novas tentativas. Limite de uso e queda do provedor passam
// em segundos, e sem isto o contato ficava sem resposta.
async function callLLMWithRetry(input: Parameters<typeof callLLM>[0], onUsage?: (u: LLMUsage) => void): Promise<string> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= LLM_RETRY_WAITS_MS.length; attempt++) {
    if (attempt > 0) await sleep(LLM_RETRY_WAITS_MS[attempt - 1]);
    try {
      const result = await callLLM(input);
      if (result.usage) onUsage?.(result.usage);
      const text = result.content.trim();
      if (text) return text;
      lastError = new Error('LLM retornou resposta vazia.');
    } catch (err) {
      lastError = err;
      console.error(JSON.stringify({ event: 'ai_llm_error', attempt, error: String(err).slice(0, 400) }));
      // Chave inválida ou pedido malformado não melhora tentando de novo.
      if (/\b(400|401|403|404)\b/.test(String(err).slice(0, 40))) break;
    }
  }
  throw lastError;
}

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;

  try {
    await requireServiceRole(req);
  } catch {
    return jsonResponse({ ok: false, error: 'Forbidden' }, { status: 403 });
  }

  // `simular`: refaz a resposta de uma mensagem antiga com outro modelo, só para
  // comparar. Não envia, não muda a conversa e grava em ai_simulations.
  let body: { message_id?: string; simular?: { modelo: string; rodada: string } };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ ok: false, error: 'JSON inválido.' }, { status: 400 });
  }
  if (!body.message_id) {
    return jsonResponse({ ok: false, error: 'message_id ausente.' }, { status: 400 });
  }

  const admin = getAdminClient();

  // 1. Load triggering message.
  const { data: msgRow, error: msgErr } = await admin
    .from('messages')
    .select('id, conversation_id, direction, sender_type, content_type, content, media_url, is_private_note, created_at')
    .eq('id', body.message_id)
    .maybeSingle();
  if (msgErr || !msgRow) {
    return jsonResponse({ ok: false, error: 'Mensagem não encontrada.' }, { status: 404 });
  }
  const message = msgRow as MessageRow;
  const sim = body.simular;

  // Guard: this function is only meant to run on inbound messages from a contact.
  // Mídia (áudio/imagem) é convertida em texto mais abaixo (após o gate da IA e
  // as credenciais): áudio pelo transcribe-audio, imagem por visão aqui mesmo.
  if (message.direction !== 'inbound' || message.sender_type !== 'contact') {
    return jsonResponse({ ok: true, skipped: 'not an inbound contact message' });
  }

  // 2. Load conversation (carrega org_id — tudo daqui pra frente é da org da
  //    conversa: credenciais, config do agente, RAG, business hours).
  const { data: convRow } = await admin
    .from('conversations')
    .select('id, org_id, contact_id, status, ai_paused, channel, channel_id, zernio_conversation_id, zernio_account_id, provider')
    .eq('id', message.conversation_id)
    .maybeSingle();
  if (!convRow) {
    return jsonResponse({ ok: false, error: 'Conversa não encontrada.' }, { status: 404 });
  }
  const conversation = convRow as ConversationRow;
  const orgId = conversation.org_id;

  // Org arquivada: não responde (sai silenciosamente).
  const { data: orgRow } = await admin
    .from('organizations')
    .select('status')
    .eq('id', orgId)
    .maybeSingle();
  if ((orgRow as { status?: string } | null)?.status !== 'active') {
    return jsonResponse({ ok: true, skipped: 'org not active' });
  }

  // Config do agente DA ORG (não há mais singleton global). As colunas do modo
  // de teste só existem depois da migration 20261028120000: se a leitura com
  // elas falhar por coluna inexistente (42703: instalação com o código novo e o
  // banco antigo), lê sem elas e o modo de teste fica desligado. Qualquer outro
  // erro deixa o agente nulo e a conversa vai para o humano, como antes, para a
  // IA não responder um contato de fora da lista por causa de uma falha de leitura.
  const AGENT_COLUMNS =
    'system_prompt, is_active, active_whatsapp, active_instagram, auto_move_leads, model, timezone, variables';
  let agentRead = await admin
    .from('ai_agent_config')
    .select(`${AGENT_COLUMNS}, test_mode, test_allowlist, reply_delay_seconds`)
    .eq('org_id', orgId)
    .maybeSingle();
  if ((agentRead.error as { code?: string } | null)?.code === '42703') {
    agentRead = await admin
      .from('ai_agent_config')
      .select(AGENT_COLUMNS)
      .eq('org_id', orgId)
      .maybeSingle();
  }
  const agent = (agentRead.data as AgentConfig | null) ?? null;

  // Comando de teste: com o modo de teste ligado, um número da lista manda
  // "#limpar" e a conversa recomeça do zero. Fora do modo de teste não existe.
  if (!sim && agent?.test_mode && message.content?.trim().toLowerCase() === '#limpar') {
    const { data: who } = await admin.from('contacts').select('phone, instagram_id').eq('id', conversation.contact_id).maybeSingle();
    const person = (who as { phone?: string | null; instagram_id?: string | null } | null) ?? {};
    if (conversation.channel !== 'instagram' && aiTestModeAllows(agent, { phone: person.phone ?? null })) {
      await admin.from('messages').delete().eq('conversation_id', conversation.id);
      await admin.from('deals').delete().eq('org_id', orgId).eq('contact_id', conversation.contact_id);
      await admin.from('conversations').update({ status: 'ai_active', ai_paused: false, unread_count: 0 }).eq('id', conversation.id);
      let notice: string | undefined;
      try {
        await sendInboxWithResolve(admin, {
          conversationRowId: conversation.id, orgId, channel: 'whatsapp', phone: person.phone ?? null, instagramId: null,
          storedZernioConversationId: conversation.zernio_conversation_id, channelId: conversation.channel_id ?? null,
          zernioAccountId: conversation.zernio_account_id ?? null, provider: conversation.provider ?? null,
        }, { text: 'Conversa de teste apagada. Pode começar de novo.' });
      } catch (err) {
        notice = err instanceof Error ? err.message : String(err);
      }
      return jsonResponse({ ok: true, test_reset: true, notice });
    }
  }

  // Conversa encerrada em que a pessoa volta a escrever é atendimento novo. Sem
  // reabrir, a IA ficava muda para quem já tinha conversado uma vez.
  if (!sim && conversation.status === 'closed') {
    await admin.from('conversations').update({ status: 'ai_active', ai_paused: false, closed_at: null }).eq('id', conversation.id);
    conversation.status = 'ai_active';
    conversation.ai_paused = false;
  }
  if (!sim && conversation.ai_paused) {
    return jsonResponse({ ok: true, skipped: 'ai paused' });
  }

  // Gate único: a IA só responde se existe agente, ele está ativo globalmente,
  // ativo para o canal desta conversa E habilitado no NÚMERO da conversa
  // (channels.ai_enabled — número pessoal de vendedor costuma desligar a IA).
  // Em QUALQUER caso em que a IA não vá responder (agente inexistente,
  // is_active=false, canal ou número desligado), a conversa vai direto para
  // atendimento humano — status human_active + ai_paused true. Esse flip
  // false→true dispara os triggers _on_handoff_autoassign (round-robin
  // org-scoped, respeitando fila/online/auto_assign_enabled) e
  // _on_handoff_notify (só o responsável, quando há um). É reversível: o
  // operador pode retomar a IA.
  const channel = conversation.channel === 'instagram' ? 'instagram' : 'whatsapp';
  const channelEnabled =
    channel === 'instagram'
      ? (agent?.active_instagram ?? false)
      : (agent?.active_whatsapp ?? true);
  // IA por número: sem channel_id (conversa legada/Instagram) = habilitado.
  let numberAiEnabled = true;
  if (conversation.channel_id) {
    const { data: chRow } = await admin
      .from('channels')
      .select('ai_enabled')
      .eq('id', conversation.channel_id)
      .maybeSingle();
    numberAiEnabled = (chRow as { ai_enabled?: boolean } | null)?.ai_enabled ?? true;
  }
  if (sim && !agent) return jsonResponse({ ok: false, error: 'sem agente' }, { status: 400 });
  if (!agent || (!sim && (agent.is_active === false || !channelEnabled || !numberAiEnabled))) {
    await admin
      .from('conversations')
      .update({ status: 'human_active', ai_paused: true, last_message_at: new Date().toISOString() })
      .eq('id', conversation.id);
    const reason = !agent || agent.is_active === false
      ? 'ai agent disabled'
      : !channelEnabled
        ? `ai disabled for channel ${channel}`
        : 'ai disabled for this number';
    return jsonResponse({ ok: true, skipped: reason, routed_to_human: true });
  }

  // Modo de teste: com ele ligado, a IA só conversa com os números da lista. O
  // contato de fora segue o mesmo caminho da IA desligada (atendimento humano).
  // O contato do Instagram não tem número e nunca está na lista.
  if (!sim && agent.test_mode) {
    const { data: testContactRow } = await admin
      .from('contacts')
      .select('phone')
      .eq('id', conversation.contact_id)
      .maybeSingle();
    const testPhone = channel === 'whatsapp'
      ? ((testContactRow as { phone?: string | null } | null)?.phone ?? null)
      : null;
    if (!aiTestModeAllows(agent, { phone: testPhone })) {
      await admin
        .from('conversations')
        .update({ status: 'human_active', ai_paused: true, last_message_at: new Date().toISOString() })
        .eq('id', conversation.id);
      console.log(JSON.stringify({
        event: 'ai_test_mode_skip',
        org_id: orgId,
        conversation_id: conversation.id,
        channel,
        allowlist_size: (agent.test_allowlist ?? []).length,
      }));
      return jsonResponse({ ok: true, skipped: 'ai test mode: contact not in allowlist', routed_to_human: true });
    }
  }

  // 3. Credentials (da org da conversa).
  const creds = await loadAppCredentials(orgId);
  const llm = chooseLLM(sim?.modelo ?? agent.model, creds);
  const { provider, apiKey: llmKey } = llm;
  if (!llmKey) {
    return jsonResponse({ ok: false, error: `Credencial ${keyNameOf(provider)} ausente. Salve a chave na tela IA, aba Modelos e chaves.` }, { status: 400 });
  }

  // Daqui em diante leva de segundos a um minuto (espera + modelo), e quem chamou
  // (gatilho do banco) não fica esperando. Nos testes, sem EdgeRuntime, responde
  // com o resultado.
  const answer = async (): Promise<Record<string, unknown>> => {

  // Imagem vira descrição logo na chegada; áudio já chega transcrito pelo
  // transcribe-audio, que chama esta função de novo.
  if (sim) {
    // A mídia da mensagem antiga já virou texto.
  } else if (pendingMedia(message) && message.content_type === 'image') {
    try {
      const desc = await describeImage(llm, message.media_url!, creds.zernio_api_key);
      message.content = desc;
    } catch (err) {
      console.error(JSON.stringify({ event: 'describe_image_error', message_id: message.id, error: String(err) }));
      message.content = '[o cliente enviou uma imagem que não foi possível abrir]';
    }
    await admin.from('messages').update({ content: message.content }).eq('id', message.id);
  } else if (message.content_type === 'image' && message.content && message.media_url && !message.content.startsWith('[imagem]')) {
    // Imagem com legenda: sem isto a IA só via a legenda.
    try {
      const desc = await describeImage(llm, message.media_url, creds.zernio_api_key);
      message.content = `${desc}\nLegenda do cliente: ${message.content}`;
      await admin.from('messages').update({ content: message.content }).eq('id', message.id);
    } catch (err) {
      console.error(JSON.stringify({ event: 'describe_image_error', message_id: message.id, error: String(err) }));
    }
  }
  if (!message.content) {
    return { ok: true, skipped: `sem conteúdo textual (content_type=${message.content_type})` };
  }

  // Espera o contato terminar de escrever. Só a última mensagem dele responde.
  const isLatestInbound = async (): Promise<boolean> => {
    if (sim) return true;
    const { data } = await admin
      .from('messages')
      .select('id')
      .eq('conversation_id', conversation.id)
      .eq('direction', 'inbound')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    return !data || (data as { id: string }).id === message.id;
  };
  const delaySeconds = Math.min(60, Math.max(0, agent.reply_delay_seconds ?? DEFAULT_REPLY_DELAY_S));
  if (!sim && delaySeconds > 0) await sleep(delaySeconds * 1000);
  if (!(await isLatestInbound())) return { ok: true, skipped: 'superseded by a newer message' };

  const loadHistory = async (): Promise<MessageRow[]> => {
    let query = admin
      .from('messages')
      .select('id, conversation_id, direction, sender_type, content_type, content, media_url, is_private_note, created_at')
      .eq('conversation_id', conversation.id);
    if (sim) query = query.lte('created_at', message.created_at);
    const { data } = await query
      .order('created_at', { ascending: false })
      .limit(HISTORY_LIMIT);
    return ((data ?? []) as MessageRow[]).reverse();
  };

  // Áudio mandado antes de um texto: espera a transcrição para responder tudo.
  let history = await loadHistory();
  for (let waited = 0; waited < MEDIA_WAIT_MS && splitBurst(history).burst.some(pendingMedia); waited += 2_500) {
    await sleep(2_500);
    history = await loadHistory();
  }

  // A equipe pode ter assumido a conversa durante a espera.
  const stillOurs = async (): Promise<boolean> => {
    if (sim) return true;
    const { data } = await admin.from('conversations').select('status, ai_paused').eq('id', conversation.id).maybeSingle();
    const c = data as { status?: string; ai_paused?: boolean } | null;
    return Boolean(c) && c!.ai_paused !== true && c!.status === 'ai_active';
  };
  if (!(await stillOurs())) return { ok: true, skipped: 'ai paused while waiting' };

  const { past, burst } = splitBurst(history);
  const inboundText = burst.map((m) => m.content).filter(Boolean).join('\n') || message.content;

  // "ok" ou "combinado" depois de uma fala nossa sem pergunta: a conversa já
  // terminou ali, e responder vira repetição. O retorno automático segue normal.
  const lastOutbound = [...past].reverse().find((m) => m.direction === 'outbound' && !m.is_private_note && m.content);
  if (acknowledgmentNeedsNoReply(inboundText, lastOutbound?.content)) {
    if (sim) {
      await admin.from('ai_simulations').insert({
        org_id: orgId, message_id: message.id, run: sim.rodada, model: llm.model, reply: '[sem resposta: só confirmou]', corrected: [],
        ms: 0, input_tokens: 0, cached_tokens: 0, output_tokens: 0,
      });
      return { ok: true, simulated: true };
    }
    return { ok: true, skipped: 'só confirmou, nada a responder' };
  }

  // Base de conhecimento. A busca leva as últimas falas do cliente, porque "e o
  // prazo?" sozinho não acha nada. Falha aqui não impede a resposta.
  let ragChunks: string[] = [];
  try {
    const recent = past.filter((m) => m.direction === 'inbound' && m.content).slice(-2).map((m) => m.content);
    const question = [...recent, inboundText].join('\n').slice(-2000);
    type Chunk = { content: string; knowledge_base_id: string };
    const embedder = chooseEmbedder(creds);
    const byWords = async (topK: number, onlyWithoutVector: boolean): Promise<Chunk[]> => {
      const { data, error } = await admin.rpc('knowledge_search_palavras', {
        p_texto: question, p_top_k: topK, p_org_id: orgId, p_so_sem_vetor: onlyWithoutVector,
        p_modelo_atual: embedder?.model ?? null,
      });
      if (error) throw new Error(error.message);
      return (data ?? []) as Chunk[];
    };
    let rows: Chunk[];
    if (embedder) {
      const { data: ragRows } = await admin.rpc('knowledge_search', {
        p_query_embedding: (await embedTexts(embedder, [question], 'query'))[0],
        p_top_k: TOP_K,
        p_org_id: orgId,
        p_embedding_model: embedder.model,
      });
      rows = ((ragRows ?? []) as Array<Chunk & { similarity: number }>).filter((r) => r.similarity >= MIN_SIMILARITY);
      // Documento sem vetor, ou com vetor de outra IA, só é achado por palavras.
      rows = [...rows, ...await byWords(2, true).catch(() => [])].slice(0, TOP_K);
    } else {
      rows = await byWords(TOP_K, false);
    }
    const ids = [...new Set(rows.map((r) => r.knowledge_base_id).filter(Boolean))];
    const { data: docs } = ids.length
      ? await admin.from('knowledge_base').select('id, name').in('id', ids)
      : { data: [] };
    const nameById = new Map(((docs ?? []) as Array<{ id: string; name: string }>).map((d) => [d.id, d.name]));
    ragChunks = rows.map((r) => `[documento: ${nameById.get(r.knowledge_base_id) ?? 'sem nome'}] ${r.content}`);
  } catch (err) {
    console.error(JSON.stringify({ event: 'ai_rag_error', conversation_id: conversation.id, error: String(err).slice(0, 300) }));
  }

  // Variáveis do prompt: nome do contato, horário, mídias e catálogo.
  const { data: contactNameRow } = await admin
    .from('contacts')
    .select('name')
    .eq('id', conversation.contact_id)
    .maybeSingle();
  const firstName = ((contactNameRow as { name?: string } | null)?.name ?? '').trim().split(/\s+/)[0] || '';

  const { data: settingsRow } = await admin
    .from('app_settings')
    .select('business_hours, out_of_hours_message')
    .eq('org_id', orgId)
    .maybeSingle();
  const timezone = agent.timezone ?? 'America/Sao_Paulo';
  const scheduleVars = buildScheduleVars(
    timezone,
    (settingsRow as { business_hours?: unknown } | null)?.business_hours,
    (settingsRow as { out_of_hours_message?: string | null } | null)?.out_of_hours_message ?? null,
  );

  const { data: mediaRows } = await admin
    .from('ai_agent_media')
    .select('label, media_url, content_type, usage_note')
    .eq('org_id', orgId);
  const mediaList = (mediaRows ?? []) as Array<{
    label: string; media_url: string; content_type: string; usage_note: string | null;
  }>;
  const mediaByLabel = new Map(mediaList.map((m) => [m.label.toLowerCase(), m]));
  const mediaLabelByUrl = new Map(mediaList.map((m) => [m.media_url, m.label]));
  // Mídia que esta conversa já recebeu sai da lista: pedir no prompt para não
  // repetir não bastou nos outros agentes.
  const sentUrls = new Set(past.filter((m) => m.direction === 'outbound' && m.media_url).map((m) => m.media_url));
  const mediaLeft = mediaList.filter((m) => !sentUrls.has(m.media_url));
  const midiasDisponiveis = mediaLeft.length
    ? mediaLeft
        .map((m) => `[MEDIA:${m.label}] (${m.content_type})${m.usage_note ? ': ' + m.usage_note : ''}`)
        .join('\n')
    : 'nenhuma (todas já foram enviadas nesta conversa)';

  const now = new Date();
  // Instalação sem a migration do catálogo devolve erro aqui e segue sem produtos.
  const { data: productRows } = await admin
    .from('products')
    .select('code, name, category, audience, description, price_full, price_promo, promo_name, promo_coupon, promo_starts_at, promo_ends_at, installments, installment_factor, checkout_url, checkout_url_alt, page_url, is_active, position')
    .eq('org_id', orgId)
    .order('position', { ascending: true });
  const products = (productRows ?? []) as unknown as CatalogProduct[];

  const { data: purchaseRows } = await admin
    .from('hotmart_events')
    .select('event_id, event, result, product_name, transaction, occurred_at, created_at, products:product_id(name)')
    .eq('org_id', orgId)
    .eq('contact_id', conversation.contact_id)
    .order('occurred_at', { ascending: false })
    .limit(20);
  const purchases = purchaseSituation((purchaseRows ?? []) as unknown as PurchaseRow[], timezone);

  const vars = {
    ...(agent.variables ?? {}),
    nome_do_contato: firstName,
    ...scheduleVars,
    midias_disponiveis: midiasDisponiveis,
    catalogo: renderCatalog(products, now, timezone),
    situacao: [saleSituation(past), purchases].filter(Boolean).join(' '),
  };

  const basePrompt =
    agent.system_prompt?.trim() ||
    'Você é um assistente de atendimento via WhatsApp. Responda em português brasileiro, de forma objetiva e educada.';
  const systemPrompt = applyVariables(basePrompt, vars);
  const openingNames = namesInUse(firstName, history.filter((m) => m.direction === 'inbound').map((m) => m.content ?? ''));
  // As respostas antigas da IA entram sem a frase de reação, para ela não copiar.
  const pastText = past
    .map((m) => {
      const text = historyText(m, mediaLabelByUrl);
      return { m, text: text && m.sender_type === 'ai' ? cleanReplyOpening(text, openingNames) : text };
    })
    .filter((x) => x.text)
    .map((x) => `[${speakerOf(x.m)}] ${x.text}`)
    .join('\n');

  // O que a IA recebeu de nós é a referência para conferir link e valor.
  const trustedLinks = [systemPrompt, ...ragChunks].join('\n');
  const trustedPrices = [trustedLinks, ...history.filter((m) => m.direction === 'inbound').map((m) => m.content ?? '')].join('\n');

  // Da mais nova para a mais antiga: diz de que produto a conversa está falando.
  const newestFirst = [inboundText, ...[...past].reverse().map((m) => m.content ?? '')];

  const used: LLMUsage = { input: 0, cached: 0, output: 0 };
  const startedAt = Date.now();
  const draft = async (correction = ''): Promise<{ text: string; problems: string[]; wrongCourse: boolean }> => {
    const raw = await callLLMWithRetry({
      provider,
      apiKey: llmKey,
      model: llm.model,
      systemPrompt,
      userPrompt: buildUserPrompt(pastText, ragChunks, inboundText, correction),
      temperature: agent.temperature ?? 0.7,
      maxTokens: agent.max_tokens ?? 1000,
    }, (u) => { used.input += u.input; used.cached += u.cached; used.output += u.output; });
    const resolved = resolveLinkMarkers(raw.replace(/^\[?assistente\]?:?\s*/i, ''), products, now);
    const problems: string[] = [];
    const course = wrongProductMarkers(raw, newestFirst, products);
    if (course.markers.length) {
      problems.push(`o link ${course.markers.join(', ')} é de ${course.linked.join(', ')}, mas a conversa está em ${course.mentioned.join(' ou ')}; use o código do produto que a pessoa quer agora e escreva o nome dele na mensagem`);
    }
    if (resolved.invalid.length) problems.push(`os marcadores ${resolved.invalid.join(', ')} não existem no catálogo`);
    const links = foreignLinks(resolved.text, products, now, trustedLinks);
    if (links.length) problems.push(`o endereço ${links.join(', ')} não existe; use só os marcadores do catálogo`);
    const prices = products.length ? unknownPrices(resolved.text, trustedPrices) : [];
    if (prices.length) problems.push(`os valores ${prices.map((v) => `R$ ${v.replace('.', ',')}`).join(', ')} não estão no catálogo; não calcule nem arredonde preço`);
    return { text: resolved.text, problems, wrongCourse: course.markers.length > 0 };
  };

  const notifyAdmins = async (title: string, body: string): Promise<void> => {
    const { data: admins } = await admin.from('app_users').select('user_id').eq('org_id', orgId).in('role', ['admin', 'operator']);
    const rows = ((admins ?? []) as Array<{ user_id: string }>).map((u) => ({
      org_id: orgId, user_id: u.user_id, type: 'handoff', conversation_id: conversation.id, title, body,
    }));
    if (rows.length) await admin.from('notifications').insert(rows);
  };

  let reply: string;
  let corrected: string[] = [];
  try {
    let d = await draft();
    if (d.problems.length) {
      corrected = d.problems;
      console.log(JSON.stringify({ event: 'ai_reply_corrected', conversation_id: conversation.id, problems: d.problems }));
      d = await draft(`${d.problems.join('; ')}. Escreva de novo corrigindo isso.`);
    }
    reply = d.text;
    if (d.wrongCourse) {
      // Insistiu no link de outro produto: pergunta em vez de mandar o errado.
      reply = 'Só pra eu te mandar o link certo: qual produto você quer?';
    } else if (d.problems.length) {
      // Errou duas vezes: sai o endereço errado e a conversa vai para a equipe.
      for (const link of foreignLinks(reply, products, now, trustedLinks)) reply = reply.split(link).join('');
      if (unknownPrices(reply, trustedPrices).length) reply = 'Deixa eu confirmar essa informação certinho com a equipe e já te respondo por aqui, tá?';
      reply = `${reply.trim()}\n[HANDOFF]`;
    }
  } catch (err) {
    const error = String(err).slice(0, 400);
    if (sim) {
      await admin.from('ai_simulations').insert({ org_id: orgId, message_id: message.id, run: sim.rodada, model: sim.modelo, error, ms: Date.now() - startedAt });
      return { ok: false, error };
    }
    console.error(JSON.stringify({ event: 'ai_reply_failed', conversation_id: conversation.id, error }));
    await notifyAdmins('A IA não conseguiu responder', error.slice(0, 200));
    // Um aviso só: se a última fala já foi este aviso, não repete.
    const lastOut = [...past].reverse().find((m) => m.direction === 'outbound');
    if (lastOut?.content === AI_FAILURE_TEXT) return { ok: false, error };
    reply = AI_FAILURE_TEXT;
  }

  const refund = extractRefundReason(reply);
  reply = refund.text;

  if (sim) {
    await admin.from('ai_simulations').insert({
      org_id: orgId, message_id: message.id, run: sim.rodada, model: llm.model, reply: cleanReplyOpening(reply, openingNames) + (refund.reason ? `\n[motivo gravado: ${refund.reason}]` : ''), corrected,
      ms: Date.now() - startedAt, input_tokens: used.input, cached_tokens: used.cached, output_tokens: used.output,
    });
    return { ok: true, simulated: true };
  }

  // Chegou mensagem nova enquanto o modelo escrevia: a execução dela responde
  // tudo junto, e esta resposta já nasceu velha.
  if (!(await isLatestInbound())) return { ok: true, skipped: 'superseded while writing' };
  if (!(await stillOurs())) return { ok: true, skipped: 'ai paused while writing' };

  if (refund.reason) {
    const { data: req } = await admin.from('refund_requests').select('id').eq('org_id', orgId).eq('contact_id', conversation.contact_id)
      .is('motivo', null).order('requested_at', { ascending: false }).limit(1);
    const reqId = (req as { id: string }[] | null)?.[0]?.id;
    if (reqId) await admin.from('refund_requests').update({ motivo: refund.reason, motivo_at: new Date().toISOString() }).eq('id', reqId);
  }

  // Marcadores: [MEDIA:rotulo] (envia mídias) e [HANDOFF] (transfere). Remove
  // ambos do texto antes de enviar.
  const mediaExtract = extractMedia(reply);
  const { text: cleanedText, handoff } = extractHandoff(mediaExtract.text);
  const mediaToSend = mediaExtract.labels
    .map((l) => mediaByLabel.get(l))
    .filter((m): m is NonNullable<typeof m> => Boolean(m) && !sentUrls.has(m!.media_url));

  // Texto: o que sobrou; se vazio mas houve handoff, usa despedida; se vazio e
  // só houve mídia, não envia texto.
  const textBody = cleanedText.trim()
    ? cleanReplyOpening(cleanedText, openingNames).replace(/\n{3,}/g, '\n\n') // buraco deixado pelo marcador
    : handoff
      ? 'Perfeito! Vou te transferir para um especialista do time aqui mesmo nesta conversa. 🙌'
      : '';

  // Prometeu confirmar com a equipe: alguém da equipe precisa ficar sabendo. A IA
  // segue atendendo, porque o resto da conversa não depende dessa resposta.
  if (!handoff && PROMISED_CHECK.test(textBody)) {
    await notifyAdmins('A IA prometeu uma resposta da equipe', `Pergunta do contato: ${inboundText.slice(0, 180)}`);
  }

  // Handoff: pausa a IA e marca a conversa p/ atendimento humano (o trigger
  // _on_handoff_notify notifica os operadores quando ai_paused vira true).
  await admin
    .from('conversations')
    .update(
      handoff
        ? { last_message_at: new Date().toISOString(), status: 'human_active', ai_paused: true, handoff_at: new Date().toISOString() }
        : { last_message_at: new Date().toISOString() },
    )
    .eq('id', conversation.id);

  // 9. Envia pelo canal da conversa (Zernio/UAZAPI). O helper resolve o contexto
  //    a partir do org_id + channel_id e auto-corrige o id salvo. Identidade do
  //    contato: phone p/ WhatsApp, instagram_id p/ Instagram.
  const { data: contactRow } = await admin
    .from('contacts')
    .select('phone, instagram_id')
    .eq('id', conversation.contact_id)
    .maybeSingle();
  const contact = (contactRow as { phone?: string; instagram_id?: string } | null) ?? {};
  const target = {
    conversationRowId: conversation.id,
    orgId,
    channel: channel as 'whatsapp' | 'instagram',
    phone: contact.phone ?? null,
    instagramId: contact.instagram_id ?? null,
    storedZernioConversationId: conversation.zernio_conversation_id,
    channelId: conversation.channel_id ?? null,
    zernioAccountId: conversation.zernio_account_id ?? null,
    provider: conversation.provider ?? null,
  };

  // Texto (persiste + envia) — só se houver.
  let textMessageId: string | null = null;
  let textError: string | null = null;
  for (const part of splitPaymentLinks(textBody).map((m) => tagPaymentLink(m, conversation.id))) {
    const { data: ins } = await admin
      .from('messages')
      .insert({ org_id: orgId, conversation_id: conversation.id, direction: 'outbound', sender_type: 'ai', content_type: 'text', content: part, is_private_note: false })
      .select('id').single();
    const outboundId = (ins as { id: string } | null)?.id ?? null;
    try {
      textMessageId = await sendInboxWithResolve(admin, target, { text: part });
      if (outboundId) await admin.from('messages').update({ meta_status: 'sent', zernio_message_id: textMessageId }).eq('id', outboundId);
    } catch (err) {
      textError = err instanceof Error ? err.message : 'Erro ao enviar via Zernio.';
      if (outboundId) await admin.from('messages').update({ meta_status: 'failed' }).eq('id', outboundId);
      break; // sem o texto, o link solto não faz sentido
    }
  }

  // Mídias (cada uma persiste + envia com attachmentUrl = URL pública).
  let mediaSent = 0;
  for (const m of mediaToSend) {
    const attachmentType =
      (['image', 'video', 'audio'].includes(m.content_type) ? m.content_type : 'file') as 'image' | 'video' | 'audio' | 'file';
    const { data: mIns } = await admin
      .from('messages')
      .insert({ org_id: orgId, conversation_id: conversation.id, direction: 'outbound', sender_type: 'ai', content_type: m.content_type, content: null, media_url: m.media_url, is_private_note: false })
      .select('id').single();
    const mId = (mIns as { id: string } | null)?.id ?? null;
    try {
      const mMsgId = await sendInboxWithResolve(admin, target, { attachmentUrl: m.media_url, attachmentType });
      if (mId) await admin.from('messages').update({ meta_status: 'sent', zernio_message_id: mMsgId }).eq('id', mId);
      mediaSent++;
    } catch (_err) {
      if (mId) await admin.from('messages').update({ meta_status: 'failed' }).eq('id', mId);
    }
  }

  await admin.from('conversations').update({ last_message_at: new Date().toISOString() }).eq('id', conversation.id);

  // Módulo 8: IA move o lead pelo funil (com sinal claro). Só quando o toggle
  // está ligado; o gate de canal já barrou canais desligados acima. Nunca
  // interrompe o fluxo principal.
  let autoMove: Awaited<ReturnType<typeof maybeAutoMoveLead>> = { moved: false, skipped: 'disabled' };
  let courseSet: Awaited<ReturnType<typeof maybeSetDealCourse>> = { set: false, skipped: 'disabled' };
  if (agent.auto_move_leads !== false) {
    try {
      // Inclui a resposta que acabou de sair: é nela que a oferta aparece.
      const transcript = [...history.filter((m) => !m.is_private_note && m.content).map((m) => `[${speakerOf(m)}] ${m.content}`), textBody ? `[Assistente] ${textBody}` : '']
        .filter(Boolean)
        .join('\n');
      autoMove = await maybeAutoMoveLead(admin, {
        provider,
        apiKey: llmKey,
        // Classificar etapa é tarefa simples e roda a cada resposta.
        model: lightModel(provider, llm.model),
        orgId,
        contactId: conversation.contact_id,
        transcript,
      });
    } catch (err) {
      autoMove = { moved: false, skipped: `error: ${err instanceof Error ? err.message : String(err)}` };
    }
    try {
      const transcript = [...history.filter((m) => !m.is_private_note && m.content).map((m) => `[${speakerOf(m)}] ${m.content}`), textBody ? `[Assistente] ${textBody}` : '']
        .filter(Boolean)
        .join('\n');
      courseSet = await maybeSetDealCourse(admin, {
        provider,
        apiKey: llmKey,
        model: lightModel(provider, llm.model),
        orgId,
        contactId: conversation.contact_id,
        transcript,
        now: new Date(),
        sentText: textBody,
      });
    } catch (err) {
      courseSet = { set: false, skipped: `error: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  return {
    ok: true,
    corrected: corrected.length ? corrected : undefined,
    sent_to_zernio: !textError,
    zernio_message_id: textMessageId,
    media_sent: mediaSent,
    rag_chunks: ragChunks.length,
    handoff,
    auto_move: autoMove,
    course_set: courseSet,
    zernio_error: textError ?? undefined,
  };
  };

  const background = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  if (!background?.waitUntil) return jsonResponse(await answer());
  background.waitUntil(
    answer()
      .then((r) => console.log(JSON.stringify({ event: 'ai_message_done', conversation_id: conversation.id, message_id: message.id, ...r })))
      .catch((err) => console.error(JSON.stringify({ event: 'ai_message_crashed', conversation_id: conversation.id, message_id: message.id, error: String(err) }))),
  );
  return jsonResponse({ ok: true, accepted: true });
});
