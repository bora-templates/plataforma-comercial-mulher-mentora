// Modelo aprovado para quem nunca conversou pela Zernio. O WhatsApp só abre conversa
// com o modelo, então ele vai direto para o telefone. O retorno automático está em
// check-follow-ups.deno.test.ts.
import assert from 'node:assert/strict';
import { cronRequest, loadEdgeHandler, type Row } from './lib/fake-backend.ts';
import { hoursOpenNow, newScenario, type Scenario } from './lib/scenario.ts';

const load = (nome: string) => loadEdgeHandler(new URL(`../../supabase/functions/${nome}/index.ts`, import.meta.url).href);
const campanha = await load('dispatch-campaign');
const equipe = await load('send-operator-template');
const funil = await load('funnel-automation');
const recompra = await load('repurchase-dispatch');
const TELEFONE = '+5511988887777';

function scenarioTest(name: string, fn: (s: Scenario, lead: { contactId: string; conversationId: string }) => Promise<void>): void {
  Deno.test({ name, sanitizeOps: false, sanitizeResources: false, async fn() {
    const s = await newScenario();
    const emCima = globalThis.fetch;
    globalThis.fetch = (async (r: RequestInfo | URL, i?: RequestInit) =>
      String(r instanceof Request ? r.url : r).includes('/auth/v1/user')
        ? Response.json({ id: 'u1', email: 'dona@loja.com', app_metadata: { role: 'admin', org_id: s.orgId } })
        : emCima(r, i)) as typeof fetch;
    try { await fn(s, s.addLead({ phone: TELEFONE, conversation: { zernio_conversation_id: null } })); } finally { globalThis.fetch = emCima; s.done(); }
  } });
}

function confere(s: Scenario, conversationId: string, values: string[]): void {
  assert.deepEqual(s.backend.zernioPhoneTemplates().map((c) => [c.body.participantId, c.body.templateName, c.body.templateParams]), [[TELEFONE, 'ola', values]]);
  assert.equal(s.backend.zernioMessages().length, 0);
  assert.match(String(s.backend.rows('conversations').find((c) => c.id === conversationId)!.zernio_conversation_id), /^zconv-/);
  const enviada = s.backend.rows('messages').filter((m) => m.conversation_id === conversationId && m.content_type === 'template');
  assert.equal(enviada.length, 1);
  assert.match(String(enviada[0].zernio_message_id), /^wamid\./);
}

scenarioTest('campanha com dado do negócio', async (s, lead) => {
  const { encryptValue } = await import('../../supabase/functions/_shared/credentials.ts');
  for (const [key, v] of [['zernio_account_id', 'zacc-1'], ['zernio_profile_id', 'perfil-1']]) s.backend.seed('public.org_settings', { org_id: s.orgId, key, value_encrypted: await encryptValue(v) });
  s.addDeal(lead.contactId, { title: 'Plano anual' });
  const template_id = s.addTemplate('ola', 'Sobre o {{1}}: ficou alguma dúvida?');
  s.backend.seed('campaigns', { id: 'camp-1', org_id: s.orgId, name: 'Teste', template_id, status: 'sending', channel_id: null, variable_mapping: { 1: { source: 'deal_field', field: 'title' } } });
  s.backend.seed('campaign_contacts', { id: 'cc-1', org_id: s.orgId, campaign_id: 'camp-1', contact_id: lead.contactId, status: 'pending', template_id_override: null });
  const body = await (await campanha(cronRequest('dispatch-campaign'))).json() as Row;
  const linha = s.backend.rows('campaign_contacts')[0];
  assert.equal(linha.status, 'sent', JSON.stringify([body, linha]));
  assert.match(String(linha.zernio_message_id), /^wamid\./);
  confere(s, lead.conversationId, ['Plano anual']);
});

scenarioTest('modelo enviado pela equipe', async (s, lead) => {
  const template_id = s.addTemplate('ola', 'Oi, {{1}}!');
  const res = await equipe(new Request('https://f.test/send-operator-template', {
    method: 'POST', headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' },
    body: JSON.stringify({ conversation_id: lead.conversationId, template_id, params: ['Maria'] }),
  }));
  assert.equal(res.status, 200, await res.clone().text());
  confere(s, lead.conversationId, ['Maria']);
});

scenarioTest('automação do funil', async (s, lead) => {
  const template_id = s.addTemplate('ola', 'Oi, {{1}}!');
  const deal_id = s.addDeal(lead.contactId, { stage_id: 'etapa-1', pipeline_id: 'p1' });
  s.backend.seed('funnel_automations', { id: 'a1', org_id: s.orgId, pipeline_id: 'p1', stage_id: 'etapa-1', name: 'x', is_active: true, actions: [{ type: 'send_template', template_id }] });
  const res = await funil(cronRequest('funnel-automation', { deal_id, stage_id: 'etapa-1' }));
  const body = await res.json() as Row;
  assert.deepEqual(body.errors ?? [], [], JSON.stringify(body));
  confere(s, lead.conversationId, ['Maria']);
});

scenarioTest('recompra', async (s, lead) => {
  s.setBusinessHours(hoursOpenNow());
  s.backend.seed('repurchase_config', { org_id: s.orgId, auto_send: true, lead_days: 3, cooldown_days: 30, template_name: 'ola', template_language: 'pt_BR' });
  s.backend.seed('repurchase_predictions', { id: 'p1', org_id: s.orgId, customer_phone: TELEFONE, customer_name: 'Maria', product_name: 'Café', predicted_next: '2026-01-01', last_sent_at: null, status: 'pending' });
  // O simulador não conhece o filtro or= (carência de envio), que não é o assunto aqui.
  const antes = globalThis.fetch;
  globalThis.fetch = ((r: RequestInfo | URL, i?: RequestInit) => {
    const url = new URL(r instanceof Request ? r.url : String(r));
    if (!url.searchParams.has('or')) return antes(r, i);
    url.searchParams.delete('or');
    return antes(r instanceof Request ? new Request(url, r) : url, i);
  }) as typeof fetch;
  const body = await (await recompra(cronRequest('repurchase-dispatch'))).json() as Row;
  assert.equal(body.sent, 1, JSON.stringify(body));
  confere(s, lead.conversationId, ['Maria', 'Café']);
});
