// ============================================================================
// ai-follow-ups: retoma quem parou de responder no meio da conversa com a IA.
// ----------------------------------------------------------------------------
// Chamada pelo pg_cron a cada 10 minutos (service role). Para cada organização
// com ai_follow_up_config.enabled:
//   1. Pega conversas de WhatsApp em que a IA falou por último, dentro das 24h.
//   2. Vê qual toque venceu (_shared/ai-follow-up.ts).
//   3. A IA decide enviar, aguardar ou encerrar, e escreve a partir da conversa.
//   4. As travas em código conferem o texto antes do envio.
// Cada toque é reservado em ai_follow_ups ANTES de enviar: a chave única impede
// que duas execuções mandem a mesma coisa.
//
// { "simular": true, "org_id", "conversas": [...] } decide e escreve sem tocar em
// conversa nenhuma e sem enviar.
// { "testar_conversa": "<id>" } roda o próximo toque só dessa conversa, de verdade,
// sem esperar o tempo e mesmo com o retorno desligado.
// { "simular_pagamentos": true, "org_id" } mostra quem receberia o contato por
// pagamento não concluído e com qual texto, sem enviar.
// { "testar_pagamento": "<contact_id>", "org_id" } envia de verdade só para esse contato,
// sem esperar o tempo e mesmo desligado.
// ============================================================================

import { requireServiceRole } from '../_shared/auth.ts';
import { getAdminClient } from '../_shared/supabase-admin.ts';
import { jsonResponse, preflight } from '../_shared/cors.ts';
import { loadAppCredentials } from '../_shared/tenant-credentials.ts';
import { callLLM, chooseLLM, type LLMProvider } from '../_shared/llm.ts';
import { sendInboxWithResolve } from '../_shared/inbox-delivery.ts';
import { sendTemplateToPhone } from '../_shared/zernio.ts';
import { loadOrgZernioContext } from '../_shared/channels.ts';
import { renderPreview } from '../_shared/follow-up-rules.ts';
import { aiTestModeAllows } from '../_shared/ai-test-mode.ts';
import { cleanReplyOpening, namesInUse } from '../_shared/reply-opening.ts';
import {
  askedToWait, type Clock, FOLLOW_UP_WINDOW_MS, followUpProblems, followUpPrompt, followUpTurn, greets, laterPrompt, localHour, overFollowUpLimit, parseFollowUpDecision,
  parseLater, pickTestimonial, scheduleReturn, templateValues, TESTIMONIAL_STEP, type Testimonial, type FollowUpConfig, type FollowUpPast, type LaterAnswer, type ReturnMode,
} from '../_shared/ai-follow-up.ts';
import { duePayments, PAYMENT_QUIET_DAYS, PAYMENT_WINDOW_H, type PaymentEvent, paymentValues } from '../_shared/payment-recovery.ts';

const MAX_PER_RUN = 25;
const CONFIG = 'org_id, enabled, delay_minutes, start_hour, end_hour, return_template_id, last_template_id, payment_enabled, payment_failed_template_id, payment_open_template_id, refund_enabled, refund_template_id';
const RECENT_SALE_DAYS = 30;

interface Config extends FollowUpConfig {
  org_id: string; enabled: boolean; return_template_id: string | null; last_template_id: string | null;
  payment_enabled: boolean; payment_failed_template_id: string | null; payment_open_template_id: string | null;
  refund_enabled: boolean; refund_template_id: string | null;
}
interface Agent {
  is_active: boolean | null; active_whatsapp: boolean | null; model: string | null; timezone: string | null;
  test_mode: boolean | null; test_allowlist: string[] | null; variables: Record<string, string> | null;
}
interface Conv {
  id: string; contact_id: string; channel_id: string | null; provider: string | null;
  zernio_conversation_id: string | null; zernio_account_id: string | null;
  contacts: { name: string | null; phone: string | null } | null;
}
interface Msg { id: string; direction: string; sender_type: string; content: string | null; media_url: string | null; created_at: string }
interface Line { de: 'pessoa' | 'ia' | 'equipe'; texto: string }
type Writer = { provider: LLMProvider; apiKey: string; model: string; agentName: string };
type Outcome = { decision: 'enviar' | 'aguardar' | 'encerrar' | 'bloqueado'; reason: string; text: string };

const transcriptOf = (lines: Line[]): string =>
  lines.map((l) => `[${l.de === 'pessoa' ? 'Pessoa' : l.de === 'ia' ? 'Você' : 'Equipe'}] ${l.texto}`).join('\n');

// Quando retomar quem pediu tempo.
async function readLater(w: Writer, lines: Line[], now: Date, timezone: string): Promise<LaterAnswer> {
  const res = await callLLM({
    provider: w.provider, apiKey: w.apiKey, model: w.model, json: true,
    systemPrompt: laterPrompt(now, timezone), userPrompt: `Conversa (cronológica):\n${transcriptOf(lines.slice(-12))}`,
  });
  return parseLater(res.content);
}

async function decide(w: Writer, lines: Line[], step: number, total: number, hours: number, firstName: string, mode?: 'combinado' | 'duvida', clock?: Clock): Promise<Outcome> {
  // As falas da pessoa desde a última resposta nossa anterior a elas.
  const lastTalk = lines.map((l) => l.de).lastIndexOf('pessoa');
  let first = lastTalk;
  while (first > 0 && lines[first - 1].de === 'pessoa') first--;
  if (!mode && lastTalk >= 0 && lines.slice(first, lastTalk + 1).some((l) => askedToWait(l.texto))) {
    return { decision: 'aguardar', reason: 'A pessoa marcou outro momento para responder ou pagar.', text: '' };
  }
  const transcript = transcriptOf(lines);
  const ours = lines.filter((l) => l.de === 'ia').map((l) => l.texto);
  const names = namesInUse(firstName, lines.filter((l) => l.de === 'pessoa').map((l) => l.texto));
  const ask = async (fix = '') => {
    const res = await callLLM({
      provider: w.provider, apiKey: w.apiKey, model: w.model, json: true,
      systemPrompt: followUpPrompt(w.agentName, step, total, hours, mode, clock),
      userPrompt: `Conversa (cronológica):\n${transcript}${fix ? `\n\nSua mensagem anterior foi recusada: ${fix}. Escreva outra corrigindo isso.` : ''}`,
    });
    const d = parseFollowUpDecision(res.content);
    if (!d) throw new Error('resposta da IA fora do formato');
    return { ...d, mensagem: greets(hours, mode, clock) ? d.mensagem : cleanReplyOpening(d.mensagem, names) };
  };
  let d = await ask();
  if (d.decisao !== 'enviar') return { decision: d.decisao, reason: d.motivo, text: '' };
  let problems = followUpProblems(d.mensagem, ours, Boolean(mode));
  if (problems.length) {
    d = await ask(problems.join('; '));
    if (d.decisao !== 'enviar') return { decision: d.decisao, reason: d.motivo, text: '' };
    problems = followUpProblems(d.mensagem, ours, Boolean(mode));
  }
  return problems.length
    ? { decision: 'bloqueado', reason: problems.join('; ').slice(0, 300), text: d.mensagem }
    : { decision: 'enviar', reason: d.motivo, text: d.mensagem };
}

type Admin = ReturnType<typeof getAdminClient>;

// A data passa das 24h da Meta: fica como próxima ação no card, para a equipe.
async function planForTeam(admin: Admin, orgId: string, contactId: string, at: Date, summary: string): Promise<void> {
  const { data } = await admin.from('deals').select('id').eq('org_id', orgId).eq('contact_id', contactId).eq('status', 'open')
    .order('updated_at', { ascending: false }).limit(1);
  const dealId = (data as { id: string }[] | null)?.[0]?.id ?? null;
  const { error } = await admin.from('crm_activities')
    .insert({ org_id: orgId, contact_id: contactId, deal_id: dealId, type: 'followup', title: `Retomar a conversa. ${summary}`.slice(0, 300), due_at: at.toISOString() });
  if (error) console.error(JSON.stringify({ event: 'ai_follow_up_task_failed', error: error.message }));
}

interface Tpl { name: string; language: string; body: string; status: string }
interface Parked {
  id: string; org_id: string; conversation_id: string; anchor_message_id: string; step: number; reason: string | null; return_at: string | null;
  conversations: (Conv & { status: string; ai_paused: boolean }) | null;
}
const PARKED = 'id, org_id, conversation_id, anchor_message_id, step, reason, return_at, conversations(id, contact_id, channel_id, provider, zernio_conversation_id, zernio_account_id, status, ai_paused, contacts:contact_id(name, phone))';
const LAST_TOUCH_AFTER_H = 48; // depois do 3º toque, que já sai perto de 1 dia
const LAST_TOUCH_UNTIL_H = 120;

// A pessoa não voltou a escrever, segue com a IA e não comprou nem saiu do funil.
async function stillParked(admin: Admin, row: Parked): Promise<boolean> {
  const c = row.conversations;
  if (!c || c.status !== 'ai_active' || c.ai_paused) return false;
  const since = new Date(Date.now() - RECENT_SALE_DAYS * 86_400_000).toISOString();
  const [{ data: lastIn }, { data: deal }, { data: sale }] = await Promise.all([
    admin.from('messages').select('id').eq('conversation_id', row.conversation_id).eq('direction', 'inbound').order('created_at', { ascending: false }).limit(1),
    admin.from('deals').select('status').eq('org_id', row.org_id).eq('contact_id', c.contact_id).order('updated_at', { ascending: false }).limit(1),
    admin.from('hotmart_events').select('id').eq('org_id', row.org_id).eq('contact_id', c.contact_id).eq('result', 'venda').gte('occurred_at', since).limit(1),
  ]);
  const status = (deal as { status: string }[] | null)?.[0]?.status;
  // Boleto, Pix ou compra mexidos depois da última fala dela: a Hotmart já mostrou o que houve,
  // e um retorno no chute ("o cartão recusou?") ou com o link de novo atrapalha.
  const { data: anchor } = await admin.from('messages').select('created_at').eq('id', row.anchor_message_id).maybeSingle();
  const anchorAt = (anchor as { created_at: string } | null)?.created_at;
  const { data: moved } = anchorAt && c.contact_id
    ? await admin.from('hotmart_events').select('id').eq('org_id', row.org_id).eq('contact_id', c.contact_id).neq('event', 'PRE_CHECKOUT').gt('created_at', anchorAt).limit(1)
    : { data: null };
  return (lastIn as { id: string }[] | null)?.[0]?.id === row.anchor_message_id && status !== 'won' && status !== 'lost' && !sale?.length && !moved?.length;
}

async function approvedTemplate(admin: Admin, orgId: string, id: string | null): Promise<Tpl | null> {
  if (!id) return null;
  const { data } = await admin.from('templates').select('name, language, body, status').eq('org_id', orgId).eq('id', id).maybeSingle();
  const t = data as Tpl | null;
  return t?.status === 'approved' ? t : null;
}

// O produto ou serviço de que a pessoa falou por último. O card guarda o primeiro, e muita
// gente muda no meio da conversa.
async function interestNow(admin: Admin, w: Writer, conversationId: string): Promise<string | null> {
  try {
    const { data } = await admin.from('messages').select('id, direction, sender_type, content, media_url, created_at')
      .eq('conversation_id', conversationId).eq('is_private_note', false).order('created_at', { ascending: false }).limit(30);
    const lines = ((data ?? []) as Msg[]).reverse().map(lineOf).filter((l): l is Line => l !== null);
    const res = await callLLM({
      provider: w.provider, apiKey: w.apiKey, model: w.model, json: true,
      systemPrompt: 'Diga qual produto ou serviço a pessoa quer, pelo que ela falou por último. Use o nome curto, como aparece na conversa, para completar "você me perguntou sobre ___". Se não der para saber, null. Responda só JSON: {"interesse":"... ou null"}',
      userPrompt: transcriptOf(lines),
    });
    const c = (JSON.parse(res.content.slice(res.content.indexOf('{'), res.content.lastIndexOf('}') + 1)) as { interesse?: unknown }).interesse;
    return typeof c === 'string' && c.toLowerCase() !== 'null' && /^[\p{L}\d .()-]{2,45}$/u.test(c.trim()) ? c.trim() : null;
  } catch {
    return null;
  }
}

async function sendTemplateTo(admin: Admin, w: Writer, row: Parked, tpl: Tpl): Promise<{ messageId: string | null; text: string }> {
  const c = row.conversations!;
  if (!c.contacts?.phone) throw new Error('contato sem telefone');
  const { data: deal } = await admin.from('deals').select('deal_products(products(name))').eq('org_id', row.org_id).eq('contact_id', c.contact_id)
    .eq('status', 'open').order('updated_at', { ascending: false }).limit(1);
  const course = await interestNow(admin, w, row.conversation_id) ?? (deal as unknown as { deal_products: { products: { name: string } | null }[] }[] | null)?.[0]?.deal_products?.[0]?.products?.name ?? null;
  const count = new Set(tpl.body.match(/\{\{\d+\}\}/g) ?? []).size;
  const values = templateValues(c.contacts.name, course).slice(0, count);
  const text = renderPreview(tpl.body, values);
  const messageId = await deliverTemplate(admin, { orgId: row.org_id, conversationId: row.conversation_id, accountId: c.zernio_account_id, phone: c.contacts.phone, tpl, values, text });
  return { messageId, text };
}

// Grava a mensagem na conversa e manda o modelo pelo telefone.
async function deliverTemplate(admin: Admin, d: {
  orgId: string; conversationId: string; accountId: string | null; phone: string; tpl: Tpl; values: string[]; text: string;
}): Promise<string | null> {
  const ctx = await loadOrgZernioContext(admin, d.orgId, d.accountId);
  const { data: ins } = await admin.from('messages')
    .insert({ org_id: d.orgId, conversation_id: d.conversationId, direction: 'outbound', sender_type: 'ai', content_type: 'template', content: d.text, is_private_note: false })
    .select('id').single();
  const messageId = (ins as { id: string } | null)?.id ?? null;
  try {
    const sent = await sendTemplateToPhone({
      apiKey: ctx.apiKey, accountId: ctx.accountId, phone: d.phone, name: d.tpl.name, language: d.tpl.language, values: d.values,
    });
    if (messageId) await admin.from('messages').update({ meta_status: 'sent', zernio_message_id: sent.messageId }).eq('id', messageId);
    await admin.from('conversations').update({ last_message_at: new Date().toISOString() }).eq('id', d.conversationId);
    return messageId;
  } catch (err) {
    if (messageId) await admin.from('messages').update({ meta_status: 'failed', error_reason: String(err).slice(0, 300) }).eq('id', messageId);
    throw err;
  }
}

interface PaymentPlan { event: PaymentEvent; kind: 'recusado' | 'aberto'; name: string | null; phone: string; conversationId: string | null; accountId: string | null; tpl: Tpl; values: string[]; text: string }

// Quem abriu o pagamento da Hotmart e não concluiu. Fica de fora quem já pagou,
// quem está com a equipe, quem voltou a escrever e quem foi chamado há pouco.
async function paymentPlans(admin: Admin, cfg: Config, agent: Agent, now: Date, anyStatus: boolean, count: (k: string) => void, only?: string): Promise<PaymentPlan[]> {
  const ago = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();
  let query = admin.from('hotmart_events')
    .select('id, event, result, contact_id, product_id, payment_type, recurrence, occurred_at')
    .eq('org_id', cfg.org_id).eq('result', 'pendente').gte('occurred_at', ago(PAYMENT_WINDOW_H));
  if (only) query = query.eq('contact_id', only);
  const { data: rows, error } = await query.order('occurred_at', { ascending: false }).limit(500);
  if (error) throw new Error(`avisos da Hotmart: ${error.message}`);
  const plans: PaymentPlan[] = [];
  for (const { event, kind } of duePayments((rows ?? []) as PaymentEvent[], only ? new Date(now.getTime() + 3600_000) : now)) {
    if (plans.length >= MAX_PER_RUN) break;
    const [contactQ, productQ, touchQ, paidQ, dealQ, convQ, tplQ] = await Promise.all([
      admin.from('contacts').select('name, phone, email').eq('id', event.contact_id!).maybeSingle(),
      admin.from('products').select('name, payment_contact').eq('id', event.product_id!).maybeSingle(),
      admin.from('ai_payment_touches').select('id').eq('org_id', cfg.org_id).eq('contact_id', event.contact_id!).gte('created_at', ago(PAYMENT_QUIET_DAYS * 24)).limit(1),
      admin.from('hotmart_events').select('id').eq('org_id', cfg.org_id).eq('contact_id', event.contact_id!)
        .in('event', ['PURCHASE_APPROVED', 'PURCHASE_COMPLETE']).gte('occurred_at', event.occurred_at).limit(1),
      admin.from('deals').select('status').eq('org_id', cfg.org_id).eq('contact_id', event.contact_id!).order('updated_at', { ascending: false }).limit(1),
      admin.from('conversations').select('id, status, ai_paused, archived, zernio_account_id').eq('org_id', cfg.org_id).eq('contact_id', event.contact_id!).maybeSingle(),
      admin.from('templates').select('name, language, body, status').eq('org_id', cfg.org_id)
        .eq('id', (kind === 'recusado' ? cfg.payment_failed_template_id : cfg.payment_open_template_id) ?? '00000000-0000-0000-0000-000000000000').maybeSingle(),
    ]);
    // Na dúvida não manda: uma leitura que falhou não pode virar mensagem.
    if ([contactQ, productQ, touchQ, paidQ, dealQ, convQ, tplQ].some((q) => q.error)) { count('pagamento: erro de leitura'); continue; }
    const contact = contactQ.data as { name: string | null; phone: string | null; email: string | null } | null;
    const product = productQ.data as { name: string; payment_contact: boolean } | null;
    const conv = convQ.data as { id: string; status: string; ai_paused: boolean; archived: boolean; zernio_account_id: string | null } | null;
    const tpl = tplQ.data as Tpl | null;
    const deal = (dealQ.data as { status: string }[] | null)?.[0]?.status;
    if (!contact?.phone || !product) { count('pagamento: sem telefone ou produto'); continue; }
    if (product.payment_contact === false) { count('pagamento: produto fora deste contato'); continue; }
    if (!tpl || (!anyStatus && tpl.status !== 'approved')) { count('pagamento: modelo não aprovado'); continue; }
    if (touchQ.data?.length) { count('pagamento: já chamado'); continue; }
    if (paidQ.data?.length || deal === 'won' || deal === 'lost') { count('pagamento: pagou ou saiu do funil'); continue; }
    if (!aiTestModeAllows(agent, { phone: contact.phone })) { count('pagamento: fora da lista de teste'); continue; }
    if (conv) {
      if (conv.status !== 'ai_active' || conv.ai_paused || conv.archived) { count('pagamento: com a equipe'); continue; }
      const { data: talk, error: talkErr } = await admin.from('messages').select('id').eq('conversation_id', conv.id).eq('direction', 'inbound').gte('created_at', event.occurred_at).limit(1);
      if (talkErr || (talk?.length && !only)) { count('pagamento: já está conversando'); continue; }
    }
    const values = paymentValues(contact.name, product.name);
    plans.push({ event, kind, name: contact.name, phone: contact.phone, conversationId: conv?.id ?? null, accountId: conv?.zernio_account_id ?? null, tpl, values, text: renderPreview(tpl.body, values) });
  }
  return plans;
}

async function paymentTouches(admin: Admin, cfg: Config, agent: Agent, now: Date, count: (k: string) => void, only?: string): Promise<void> {
  const hour = localHour(now, agent.timezone ?? 'America/Sao_Paulo');
  if (!only && (hour < cfg.start_hour || hour >= cfg.end_hour)) return;
  for (const p of await paymentPlans(admin, cfg, agent, now, false, count, only)) {
    const { data: claim, error } = await admin.from('ai_payment_touches')
      .insert({ org_id: cfg.org_id, contact_id: p.event.contact_id, hotmart_event_id: p.event.id, kind: p.kind, content: p.text }).select('id').single();
    if (error || !claim) { count('pagamento: já reservado'); continue; }
    const id = (claim as { id: string }).id;
    try {
      let conversationId = p.conversationId;
      if (!conversationId) {
        const { data, error: convErr } = await admin.from('conversations')
          .upsert({ org_id: cfg.org_id, contact_id: p.event.contact_id, last_message_at: new Date().toISOString() }, { onConflict: 'org_id,contact_id' }).select('id').single();
        if (convErr) throw new Error(`conversa: ${convErr.message}`);
        conversationId = (data as { id: string }).id;
      }
      const messageId = await deliverTemplate(admin, { orgId: cfg.org_id, conversationId, accountId: p.accountId, phone: p.phone, tpl: p.tpl, values: p.values, text: p.text });
      await admin.from('ai_payment_touches').update({ decision: 'enviar', conversation_id: conversationId, message_id: messageId }).eq('id', id);
      count('pagamento: enviado');
    } catch (err) {
      await admin.from('ai_payment_touches').update({ decision: 'erro', reason: String(err instanceof Error ? err.message : err).slice(0, 300) }).eq('id', id);
      count('pagamento: falha no envio');
    }
  }
}

// Quem pediu reembolso na Hotmart (PURCHASE_PROTEST). Cada pedido vira um registro
// em refund_requests (a hora do pedido é a chegada do aviso: a Hotmart repete nele a data
// da compra), com o produto, a data da compra e se está nos 7 dias de garantia,
// mesmo com o contato desligado, para aparecer nos Resultados. Com o contato ligado e
// o modelo aprovado, a IA chama a pessoa para entender o motivo. Não faz o reembolso.
const REFUND_WINDOW_H = 72;
const GUARANTEE_DAYS = 7;
async function refundTouches(admin: Admin, cfg: Config, agent: Agent, now: Date, count: (k: string) => void): Promise<void> {
  const since = new Date(now.getTime() - REFUND_WINDOW_H * 3600_000).toISOString();
  const { data: rows, error } = await admin.from('hotmart_events')
    .select('id, contact_id, transaction, product_name, amount, created_at, products:product_id(name)')
    .eq('org_id', cfg.org_id).eq('event', 'PURCHASE_PROTEST').neq('result', 'teste').gte('created_at', since)
    .order('created_at', { ascending: true }).limit(MAX_PER_RUN);
  if (error) throw new Error(`pedidos de reembolso: ${error.message}`);
  const hour = localHour(now, agent.timezone ?? 'America/Sao_Paulo');
  const inHours = hour >= cfg.start_hour && hour < cfg.end_hour;
  const tpl = cfg.refund_enabled ? await approvedTemplate(admin, cfg.org_id, cfg.refund_template_id) : null;
  type Ev = { id: string; contact_id: string | null; transaction: string | null; product_name: string | null; amount: number | null; created_at: string; products: { name: string } | null };
  for (const ev of (rows ?? []) as unknown as Ev[]) {
    const { data: done } = await admin.from('refund_requests').select('id').eq('hotmart_event_id', ev.id).maybeSingle();
    if (done) continue;
    // Ligado, mas fora do horário: espera o horário para registrar e chamar de uma vez.
    if (cfg.refund_enabled && tpl && !inHours) { count('reembolso: fora do horário'); continue; }
    const [saleQ, contactQ, convQ] = await Promise.all([
      ev.transaction
        ? admin.from('hotmart_events').select('occurred_at').eq('org_id', cfg.org_id).eq('transaction', ev.transaction)
          .in('event', ['PURCHASE_APPROVED', 'PURCHASE_COMPLETE']).order('occurred_at', { ascending: true }).limit(1)
        : Promise.resolve({ data: [], error: null }),
      ev.contact_id ? admin.from('contacts').select('name, phone').eq('id', ev.contact_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
      ev.contact_id ? admin.from('conversations').select('id, status, ai_paused, archived, zernio_account_id').eq('org_id', cfg.org_id).eq('contact_id', ev.contact_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
    ]);
    if (saleQ.error || contactQ.error || convQ.error) { count('reembolso: erro de leitura'); continue; }
    const boughtAt = ((saleQ.data ?? []) as { occurred_at: string }[])[0]?.occurred_at ?? null;
    const within = boughtAt ? Date.parse(ev.created_at) - Date.parse(boughtAt) <= GUARANTEE_DAYS * 86_400_000 : null;
    const product = ev.products?.name ?? ev.product_name ?? 'produto';
    const contact = contactQ.data as { name: string | null; phone: string | null } | null;
    const conv = convQ.data as { id: string; status: string; ai_paused: boolean; archived: boolean; zernio_account_id: string | null } | null;
    let skip: string | null = null;
    if (!cfg.refund_enabled) skip = 'Contato com quem pede reembolso desligado.';
    else if (!tpl) skip = 'Modelo da mensagem de reembolso ainda não aprovado pela Meta.';
    else if (!contact?.phone) skip = 'O aviso da compra não trouxe o telefone.';
    else if (!aiTestModeAllows(agent, { phone: contact.phone })) skip = 'Fora da lista de teste da IA.';
    else if (conv && (conv.status !== 'ai_active' || conv.ai_paused || conv.archived)) skip = 'A conversa está com a equipe.';
    else if (conv) {
      const { data: talk } = await admin.from('messages').select('id').eq('conversation_id', conv.id).eq('direction', 'inbound').gte('created_at', ev.created_at).limit(1);
      if (talk?.length) skip = 'A pessoa já escreveu depois do pedido.';
    }
    const values = paymentValues(contact?.name, product);
    const text = tpl ? renderPreview(tpl.body, values) : null;
    const { data: claim, error: claimErr } = await admin.from('refund_requests').insert({
      org_id: cfg.org_id, hotmart_event_id: ev.id, contact_id: ev.contact_id, transaction: ev.transaction, product_name: product,
      amount: ev.amount, bought_at: boughtAt, requested_at: ev.created_at, within_guarantee: within,
      decision: skip ? 'sem_envio' : 'processando', reason: skip, content: skip ? null : text, conversation_id: conv?.id ?? null,
    }).select('id').single();
    if (claimErr || !claim) { count('reembolso: já registrado'); continue; }
    if (skip) { count('reembolso: registrado sem envio'); continue; }
    const id = (claim as { id: string }).id;
    try {
      let conversationId = conv?.id ?? null;
      if (!conversationId) {
        const { data, error: convErr } = await admin.from('conversations')
          .upsert({ org_id: cfg.org_id, contact_id: ev.contact_id, last_message_at: new Date().toISOString() }, { onConflict: 'org_id,contact_id' }).select('id').single();
        if (convErr) throw new Error(`conversa: ${convErr.message}`);
        conversationId = (data as { id: string }).id;
      }
      const messageId = await deliverTemplate(admin, { orgId: cfg.org_id, conversationId, accountId: conv?.zernio_account_id ?? null, phone: contact!.phone!, tpl: tpl!, values, text: text! });
      await admin.from('refund_requests').update({ decision: 'enviar', conversation_id: conversationId, message_id: messageId }).eq('id', id);
      count('reembolso: enviado');
    } catch (err) {
      await admin.from('refund_requests').update({ decision: 'erro', reason: String(err instanceof Error ? err.message : err).slice(0, 300) }).eq('id', id);
      count('reembolso: falha no envio');
    }
  }
}

// Fora das 24h: a data que a pessoa marcou e o último retorno, 3 dias depois.
// Cada linha é reservada antes do envio, então nada sai duas vezes.
async function templateTouches(admin: Admin, cfg: Config, agent: Agent, writer: Writer, now: Date, count: (k: string) => void): Promise<void> {
  const hour = localHour(now, agent.timezone ?? 'America/Sao_Paulo');
  if (hour < cfg.start_hour || hour >= cfg.end_hour) return;

  const back = await approvedTemplate(admin, cfg.org_id, cfg.return_template_id);
  if (back) {
    const { data } = await admin.from('ai_follow_ups').select(PARKED).eq('org_id', cfg.org_id)
      .eq('return_mode', 'equipe').is('notified_at', null).lte('return_at', now.toISOString()).limit(MAX_PER_RUN);
    for (const row of (data ?? []) as unknown as Parked[]) {
      if (!aiTestModeAllows(agent, { phone: row.conversations?.contacts?.phone ?? null })) continue;
      await admin.from('ai_follow_ups').update({ notified_at: now.toISOString() }).eq('id', row.id);
      if (!(await stillParked(admin, row))) { count('data marcada: já voltou ou saiu'); continue; }
      await touch(row, row.step + 1, back, 'Chegou o dia que a pessoa marcou.');
      await admin.from('crm_activities').update({ done: true, done_at: now.toISOString() })
        .eq('contact_id', row.conversations!.contact_id).eq('due_at', row.return_at ?? '').like('title', 'Retomar a conversa.%');
    }
  }

  const last = await approvedTemplate(admin, cfg.org_id, cfg.last_template_id);
  if (last) {
    const at = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();
    const { data } = await admin.from('ai_follow_ups').select(PARKED).eq('org_id', cfg.org_id)
      .eq('step', 3).in('decision', ['enviar', 'bloqueado']).lte('created_at', at(LAST_TOUCH_AFTER_H)).gte('created_at', at(LAST_TOUCH_UNTIL_H)).limit(100);
    const rows = (data ?? []) as unknown as Parked[];
    const { data: doneRows } = rows.length
      ? await admin.from('ai_follow_ups').select('anchor_message_id').or('step.eq.4,decision.eq.aguardar').in('anchor_message_id', rows.map((r) => r.anchor_message_id))
      : { data: [] };
    const done = new Set(((doneRows ?? []) as { anchor_message_id: string }[]).map((r) => r.anchor_message_id));
    for (const row of rows.filter((r) => !done.has(r.anchor_message_id)).slice(0, MAX_PER_RUN)) {
      if (!aiTestModeAllows(agent, { phone: row.conversations?.contacts?.phone ?? null })) continue;
      if (await stillParked(admin, row)) await touch(row, 4, last, 'Último retorno, com modelo da Meta.');
    }
  }

  async function touch(row: Parked, step: number, tpl: Tpl, why: string): Promise<void> {
    const { data: claim, error } = await admin.from('ai_follow_ups')
      .insert({ org_id: row.org_id, conversation_id: row.conversation_id, anchor_message_id: row.anchor_message_id, step }).select('id').single();
    if (error || !claim) { count('já reservado'); return; }
    const id = (claim as { id: string }).id;
    try {
      const sent = await sendTemplateTo(admin, writer, row, tpl);
      await admin.from('ai_follow_ups').update({ decision: 'enviar', reason: why, content: sent.text, message_id: sent.messageId }).eq('id', id);
      count('modelo enviado');
    } catch (err) {
      await admin.from('ai_follow_ups').update({ decision: 'erro', reason: String(err instanceof Error ? err.message : err).slice(0, 300) }).eq('id', id);
      count('falha no modelo');
    }
  }
}

// Sem modelo aprovado, o dia marcado avisa a equipe no sininho, uma vez. Se a
// pessoa já voltou a escrever ou saiu do funil, o aviso não faz mais falta.
async function notifyDueReturns(admin: Admin, now: Date): Promise<number> {
  const { data } = await admin.from('ai_follow_ups')
    .select('id, org_id, conversation_id, anchor_message_id, reason, conversations(contact_id, contacts(name, phone))')
    .eq('return_mode', 'equipe').is('notified_at', null).lte('return_at', new Date(now.getTime() - 24 * 3600_000).toISOString()).limit(50);
  let sent = 0;
  for (const row of (data ?? []) as unknown as {
    id: string; org_id: string; conversation_id: string; anchor_message_id: string; reason: string | null;
    conversations: { contact_id: string; contacts: { name: string | null; phone: string | null } | null } | null;
  }[]) {
    await admin.from('ai_follow_ups').update({ notified_at: now.toISOString() }).eq('id', row.id);
    const [{ data: lastIn }, { data: deal }] = await Promise.all([
      admin.from('messages').select('id').eq('conversation_id', row.conversation_id).eq('direction', 'inbound').order('created_at', { ascending: false }).limit(1),
      admin.from('deals').select('status').eq('org_id', row.org_id).eq('contact_id', row.conversations?.contact_id ?? '').order('updated_at', { ascending: false }).limit(1),
    ]);
    const status = (deal as { status: string }[] | null)?.[0]?.status;
    if ((lastIn as { id: string }[] | null)?.[0]?.id !== row.anchor_message_id || status === 'won' || status === 'lost') continue;
    const { data: users } = await admin.from('app_users').select('user_id').eq('org_id', row.org_id);
    const who = row.conversations?.contacts?.name || row.conversations?.contacts?.phone || 'uma pessoa';
    const rows = ((users ?? []) as { user_id: string }[]).map((u) => ({
      org_id: row.org_id, user_id: u.user_id, type: 'handoff', conversation_id: row.conversation_id,
      title: `Passou o dia de retomar com ${who}`, body: (row.reason ?? 'A pessoa marcou esta data.').slice(0, 200),
    }));
    if (rows.length) await admin.from('notifications').insert(rows);
    sent++;
  }
  return sent;
}

const lineOf = (m: Msg): Line | null => {
  const texto = m.content?.trim() || (m.media_url ? '(enviou uma imagem ou um arquivo)' : '');
  if (!texto) return null;
  return { de: m.direction === 'inbound' ? 'pessoa' : m.sender_type === 'ai' ? 'ia' : 'equipe', texto };
};

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  try {
    await requireServiceRole(req);
  } catch {
    return jsonResponse({ ok: false, error: 'Forbidden' }, { status: 403 });
  }
  const admin = getAdminClient();
  const body = await req.json().catch(() => ({})) as {
    simular?: boolean; simular_pagamentos?: boolean; testar_pagamento?: string; org_id?: string; testar_conversa?: string;
    conversas?: { nome?: string; toque?: number; horas?: number; modo?: 'combinado' | 'duvida'; agora?: string; mensagens: Line[] }[];
  };

  const writerOf = async (orgId: string): Promise<{ agent: Agent; writer: Writer } | null> => {
    const { data } = await admin.from('ai_agent_config')
      .select('is_active, active_whatsapp, model, timezone, test_mode, test_allowlist, variables')
      .eq('org_id', orgId).maybeSingle();
    const agent = data as Agent | null;
    if (!agent) return null;
    const { provider, model, apiKey } = chooseLLM(agent.model, await loadAppCredentials(orgId));
    if (!apiKey) return null;
    return {
      agent,
      writer: { provider, apiKey, model, agentName: agent.variables?.nome_do_agente ?? 'a atendente' },
    };
  };

  if (body.simular_pagamentos || body.testar_pagamento) {
    const ctx = body.org_id ? await writerOf(body.org_id) : null;
    const { data: cfg } = await admin.from('ai_follow_up_config').select(CONFIG).eq('org_id', body.org_id ?? '').maybeSingle();
    if (!ctx || !cfg) return jsonResponse({ ok: false, error: 'Organização sem configuração' }, { status: 400 });
    const fora: Record<string, number> = {};
    if (body.testar_pagamento) {
      await paymentTouches(admin, cfg as unknown as Config, ctx.agent, new Date(), (k) => { fora[k] = (fora[k] ?? 0) + 1; }, body.testar_pagamento);
      return jsonResponse({ ok: true, resultado: fora });
    }
    const plans = await paymentPlans(admin, cfg as unknown as Config, ctx.agent, new Date(), true, (k) => { fora[k] = (fora[k] ?? 0) + 1; });
    return jsonResponse({ ok: true, simulado: true, fora, receberiam: plans.map((p) => ({ nome: p.name, final: p.phone.slice(-4), tipo: p.kind, texto: p.text })) });
  }

  if (body.simular) {
    const ctx = body.org_id ? await writerOf(body.org_id) : null;
    if (!ctx) return jsonResponse({ ok: false, error: 'IA não configurada para esta organização' }, { status: 400 });
    const out = await Promise.all((body.conversas ?? []).slice(0, 12).map(async (c) => {
      try {
        const o = await decide(ctx.writer, c.mensagens, c.toque ?? 1, 3, c.horas ?? 1, '', c.modo, { now: c.agora ? new Date(c.agora) : new Date(), timezone: ctx.agent.timezone ?? 'America/Sao_Paulo' });
        if (o.decision !== 'aguardar') return { nome: c.nome, toque: c.toque ?? 1, ...o };
        const at = new Date();
        const tz = ctx.agent.timezone ?? 'America/Sao_Paulo';
        const answer = await readLater(ctx.writer, c.mensagens, at, tz);
        const talkedAt = new Date(at.getTime() - (c.horas ?? 1) * 3600_000);
        const back = scheduleReturn({ answer, now: at, lastInboundAt: talkedAt, lastReplyAt: talkedAt, timezone: tz, config: { delay_minutes: [60, 300, 1320], start_hour: 8, end_hour: 21 } });
        return { nome: c.nome, toque: c.toque ?? 1, ...o, retorno: back.mode, quando: back.at?.toLocaleString('pt-BR', { timeZone: tz }) ?? null, resumo: answer.resumo };
      } catch (err) {
        return { nome: c.nome, erro: String(err).slice(0, 200) };
      }
    }));
    return jsonResponse({ ok: true, simulado: true, resultados: out });
  }

  const now = new Date();
  const only = body.testar_conversa ?? null;
  let configQuery = admin.from('ai_follow_up_config').select(CONFIG);
  if (only) {
    const { data: target } = await admin.from('conversations').select('org_id').eq('id', only).maybeSingle();
    if (!target) return jsonResponse({ ok: false, error: 'Conversa não encontrada' }, { status: 404 });
    configQuery = configQuery.eq('org_id', (target as { org_id: string }).org_id);
  } else {
    configQuery = configQuery.or('enabled.eq.true,payment_enabled.eq.true,refund_enabled.eq.true');
  }
  const { data: configs, error } = await configQuery;
  if (error) return jsonResponse({ ok: false, error: error.message }, { status: 500 });

  const tally: Record<string, number> = {};
  const count = (k: string) => { tally[k] = (tally[k] ?? 0) + 1; };
  let written = 0;
  if (!only) {
    const due = await notifyDueReturns(admin, now);
    if (due) tally['equipe avisada'] = due;
  }

  for (const cfg of (configs ?? []) as Config[]) {
    const { data: org } = await admin.from('organizations').select('id').eq('id', cfg.org_id).eq('status', 'active').maybeSingle();
    if (!org) continue;
    const ctx = await writerOf(cfg.org_id);
    if (!ctx || ctx.agent.is_active === false || ctx.agent.active_whatsapp === false) { count('ia desligada'); continue; }
    const timezone = ctx.agent.timezone ?? 'America/Sao_Paulo';
    if (!only && cfg.payment_enabled) {
      try { await paymentTouches(admin, cfg, ctx.agent, now, count); } catch (err) {
        console.error(JSON.stringify({ event: 'payment_touches_failed', error: String(err).slice(0, 300) }));
        count('pagamento: erro');
      }
    }
    if (!only) {
      try { await refundTouches(admin, cfg, ctx.agent, now, count); } catch (err) {
        console.error(JSON.stringify({ event: 'refund_touches_failed', error: String(err).slice(0, 300) }));
        count('reembolso: erro');
      }
    }
    if (!only && !cfg.enabled) continue;
    if (!only) await templateTouches(admin, cfg, ctx.agent, ctx.writer, now, count);

    const { data: offRows } = await admin.from('channels').select('id').eq('org_id', cfg.org_id).eq('ai_enabled', false);
    const channelsOff = new Set(((offRows ?? []) as { id: string }[]).map((c) => c.id));

    let convQuery = admin.from('conversations')
      .select('id, contact_id, channel_id, provider, zernio_conversation_id, zernio_account_id, contacts:contact_id(name, phone)')
      .eq('org_id', cfg.org_id).eq('channel', 'whatsapp').eq('status', 'ai_active').eq('ai_paused', false).eq('archived', false)
      .gte('last_message_at', new Date(now.getTime() - FOLLOW_UP_WINDOW_MS).toISOString());
    if (only) convQuery = convQuery.eq('id', only);
    const { data: convRows, error: convErr } = await convQuery.order('last_message_at', { ascending: true }).limit(300);
    if (convErr) { count('erro ao ler conversas'); continue; }

    for (const conv of (convRows ?? []) as unknown as Conv[]) {
      if (written >= MAX_PER_RUN) { count('fica para a próxima rodada'); continue; }
      if (conv.channel_id && channelsOff.has(conv.channel_id)) { count('IA desligada no número'); continue; }
      if (!aiTestModeAllows(ctx.agent, { phone: conv.contacts?.phone ?? null })) { count('fora da lista de teste'); continue; }

      const { data: msgRows } = await admin.from('messages')
        .select('id, direction, sender_type, content, media_url, created_at')
        .eq('conversation_id', conv.id).eq('is_private_note', false)
        .order('created_at', { ascending: false }).limit(40);
      const msgs = ((msgRows ?? []) as Msg[]).reverse();
      const last = msgs[msgs.length - 1];
      if (!last || last.direction !== 'outbound' || last.sender_type !== 'ai') { count('não é a vez da pessoa'); continue; }
      const anchor = [...msgs].reverse().find((m) => m.direction === 'inbound');
      if (!anchor) { count('a pessoa nunca escreveu'); continue; }

      const { data: pastRows } = await admin.from('ai_follow_ups')
        .select('step, decision, created_at, message_id, return_mode, return_at').eq('anchor_message_id', anchor.id);
      const past = (pastRows ?? []) as (FollowUpPast & { message_id: string | null })[];
      const touchIds = new Set(past.map((p) => p.message_id));
      const reply = [...msgs].reverse().find((m) => m.direction === 'outbound' && !touchIds.has(m.id) && (m.content || !m.media_url));
      if (!reply || reply.created_at < anchor.created_at) { count('sem resposta da IA'); continue; }

      const turn = followUpTurn({
        now, timezone, config: only ? { delay_minutes: cfg.delay_minutes.map(() => 0), start_hour: 0, end_hour: 24 } : cfg,
        past: only ? past.map((p) => ({ ...p, created_at: new Date(0).toISOString(), return_at: p.return_at ? new Date(0).toISOString() : null })) : past,
        lastInboundAt: new Date(anchor.created_at), lastReplyAt: new Date(reply.created_at),
      });
      if (!turn.step) { count(turn.wait!); continue; }

      // Comprou ou já saiu do funil: nada a retomar.
      const since = new Date(now.getTime() - RECENT_SALE_DAYS * 86_400_000).toISOString();
      const [{ data: sale }, { data: deals }] = await Promise.all([
        admin.from('hotmart_events').select('id').eq('org_id', cfg.org_id).eq('contact_id', conv.contact_id).eq('result', 'venda').gte('occurred_at', since).limit(1),
        admin.from('deals').select('status, deal_products(products:product_id(name))').eq('org_id', cfg.org_id).eq('contact_id', conv.contact_id).order('updated_at', { ascending: false }).limit(1),
      ]);
      const dealStatus = (deals as { status: string }[] | null)?.[0]?.status;
      if (sale?.length || dealStatus === 'won' || dealStatus === 'lost') { count('comprou ou saiu do funil'); continue; }

      if (!only && !turn.mode) {
        const { data: recent, error: recentErr } = await admin.from('ai_follow_ups').select('created_at')
          .eq('conversation_id', conv.id).eq('decision', 'enviar').gte('created_at', new Date(now.getTime() - 7 * 86_400_000).toISOString());
        // Na dúvida não manda.
        if (recentErr) { count('erro ao ler os retornos'); continue; }
        if (overFollowUpLimit(((recent ?? []) as { created_at: string }[]).map((r) => new Date(r.created_at)), now, timezone)) { count('limite de retornos'); continue; }
      }

      const { data: claim, error: claimErr } = await admin.from('ai_follow_ups')
        .insert({ org_id: cfg.org_id, conversation_id: conv.id, anchor_message_id: anchor.id, step: turn.step })
        .select('id').single();
      if (claimErr || !claim) { count('já reservado'); continue; }
      const claimId = (claim as { id: string }).id;
      written++;

      let outcome: Outcome;
      let back: { mode: ReturnMode; at: Date | null } | null = null;
      const lines = msgs.map(lineOf).filter((l): l is Line => l !== null);
      try {
        const hours = Math.max(1, Math.round((now.getTime() - new Date(anchor.created_at).getTime()) / 3600_000));
        const firstName = (conv.contacts?.name ?? '').trim().split(/\s+/)[0] ?? '';
        outcome = await decide(ctx.writer, lines, turn.step, cfg.delay_minutes.length, hours, firstName, turn.mode, { now, timezone, last: new Date(last.created_at) });
        if (outcome.decision === 'aguardar' && !turn.mode) {
          const answer = await readLater(ctx.writer, lines, now, timezone);
          back = scheduleReturn({ answer, now, timezone, config: cfg, lastInboundAt: new Date(anchor.created_at), lastReplyAt: new Date(reply.created_at) });
          if (answer.resumo) outcome.reason = answer.resumo;
        }
      } catch (err) {
        // Nada saiu: libera o toque para a próxima rodada.
        console.error(JSON.stringify({ event: 'ai_follow_up_failed', conversation_id: conv.id, error: String(err).slice(0, 300) }));
        await admin.from('ai_follow_ups').delete().eq('id', claimId);
        count('erro da IA');
        continue;
      }

      // Print de quem passou no mesmo produto, uma vez por conversa.
      let print: Testimonial | null = null;
      if (outcome.decision === 'enviar' && turn.step === TESTIMONIAL_STEP && !turn.mode) {
        const [{ data: media }, { data: sent }] = await Promise.all([
          admin.from('ai_agent_media').select('label, media_url, content_type, usage_note').eq('org_id', cfg.org_id),
          admin.from('messages').select('media_url').eq('conversation_id', conv.id).eq('direction', 'outbound').not('media_url', 'is', null),
        ]);
        const card = (deals as unknown as { deal_products: { products: { name: string } | null }[] | null }[] | null)?.[0];
        const productNames = (card?.deal_products ?? []).map((d) => d.products?.name ?? '').filter(Boolean);
        print = pickTestimonial((media ?? []) as Testimonial[], productNames, new Set(((sent ?? []) as { media_url: string }[]).map((m) => m.media_url)));
      }

      if (outcome.decision === 'enviar') {
        // A pessoa pode ter escrito, ou a equipe assumido, enquanto a IA pensava.
        const [{ data: fresh }, { data: newest }] = await Promise.all([
          admin.from('conversations').select('status, ai_paused').eq('id', conv.id).maybeSingle(),
          admin.from('messages').select('id').eq('conversation_id', conv.id).eq('is_private_note', false).order('created_at', { ascending: false }).limit(1),
        ]);
        const state = fresh as { status: string; ai_paused: boolean } | null;
        if (state?.status !== 'ai_active' || state.ai_paused || (newest as { id: string }[] | null)?.[0]?.id !== last.id) {
          await admin.from('ai_follow_ups').delete().eq('id', claimId);
          count('a conversa andou');
          continue;
        }
        const target = {
          conversationRowId: conv.id, orgId: cfg.org_id, channel: 'whatsapp' as const, phone: conv.contacts?.phone ?? null, instagramId: null,
          storedZernioConversationId: conv.zernio_conversation_id, channelId: conv.channel_id, zernioAccountId: conv.zernio_account_id, provider: conv.provider,
        };
        // O print vai antes, para a pergunta continuar sendo a última mensagem. Se falhar, o texto segue.
        if (print) {
          const { data: img } = await admin.from('messages')
            .insert({ org_id: cfg.org_id, conversation_id: conv.id, direction: 'outbound', sender_type: 'ai', content_type: 'image', content: null, media_url: print.media_url, is_private_note: false })
            .select('id').single();
          const imgId = (img as { id: string } | null)?.id ?? null;
          try {
            const zid = await sendInboxWithResolve(admin, target, { attachmentUrl: print.media_url, attachmentType: 'image' });
            if (imgId) await admin.from('messages').update({ meta_status: 'sent', zernio_message_id: zid }).eq('id', imgId);
            count('depoimento enviado');
          } catch (err) {
            if (imgId) await admin.from('messages').update({ meta_status: 'failed', error_reason: String(err).slice(0, 300) }).eq('id', imgId);
            count('falha no depoimento');
          }
        }
        const { data: ins } = await admin.from('messages')
          .insert({ org_id: cfg.org_id, conversation_id: conv.id, direction: 'outbound', sender_type: 'ai', content_type: 'text', content: outcome.text, is_private_note: false })
          .select('id').single();
        const messageId = (ins as { id: string } | null)?.id ?? null;
        try {
          const zid = await sendInboxWithResolve(admin, target, { text: outcome.text });
          if (messageId) await admin.from('messages').update({ meta_status: 'sent', zernio_message_id: zid }).eq('id', messageId);
          await admin.from('ai_follow_ups').update({ decision: 'enviar', reason: outcome.reason, content: outcome.text, message_id: messageId }).eq('id', claimId);
          await admin.from('conversations').update({ last_message_at: new Date().toISOString() }).eq('id', conv.id);
          count('enviado');
        } catch (err) {
          const why = err instanceof Error ? err.message : String(err);
          if (messageId) await admin.from('messages').update({ meta_status: 'failed', error_reason: why.slice(0, 300) }).eq('id', messageId);
          await admin.from('ai_follow_ups').update({ decision: 'erro', reason: why.slice(0, 300), content: outcome.text, message_id: messageId }).eq('id', claimId);
          count('falha no envio');
        }
        continue;
      }
      await admin.from('ai_follow_ups').update({
        decision: outcome.decision, reason: outcome.reason, content: outcome.text || null,
        return_mode: back?.mode ?? null, return_at: back?.at?.toISOString() ?? null,
      }).eq('id', claimId);
      if (back?.mode === 'equipe' && back.at) await planForTeam(admin, cfg.org_id, conv.contact_id, back.at, outcome.reason);
      count(back ? `aguardar: ${back.mode}` : outcome.decision);
    }
  }
  console.log(JSON.stringify({ event: 'ai_follow_ups', ...tally }));
  return jsonResponse({ ok: true, resumo: tally });
});
