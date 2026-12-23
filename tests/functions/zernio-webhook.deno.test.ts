// zernio-webhook de ponta a ponta, no que a plataforma faz com message.sent.
// Mensagem enviada pelo aplicativo do celular (número em coexistência) entra na
// conversa como fala do dono e tira a IA; os outros message.sent só mexem no status.
import assert from 'node:assert/strict';
import { loadEdgeHandler, type Row, TEST_ENV } from './lib/fake-backend.ts';
import { newScenario, type Scenario } from './lib/scenario.ts';
import { encryptValue } from '../../supabase/functions/_shared/credentials.ts';

const handler = await loadEdgeHandler(new URL('../../supabase/functions/zernio-webhook/index.ts', import.meta.url).href);
const SECRET = 'segredo-de-teste';

async function sign(body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  return Array.from(mac).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function post(s: Scenario, payload: Row): Promise<{ status: number; body: Row }> {
  const raw = JSON.stringify(payload);
  const res = await handler(new Request(`${TEST_ENV.SUPABASE_URL}/functions/v1/zernio-webhook?org=${s.orgId}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': await sign(raw) }, body: raw,
  }));
  return { status: res.status, body: await res.json() as Row };
}

function scenarioTest(name: string, fn: (s: Scenario) => Promise<void>): void {
  Deno.test({ name, sanitizeOps: false, sanitizeResources: false, async fn() {
    const s = await newScenario();
    try {
      s.backend.seed('public.org_settings', { org_id: s.orgId, key: 'zernio_webhook_secret', value_encrypted: await encryptValue(SECRET) });
      await fn(s);
    } finally { s.done(); }
  } });
}

const doCelular = (id: string, patch: Row = {}): Row => ({
  id: `evt-${id}`, event: 'message.sent',
  message: { id, platformMessageId: `wamid.${id}`, conversationId: 'zconv-1', platform: 'whatsapp', direction: 'outgoing', text: 'Oi, aqui é da equipe.', attachments: [], source: 'whatsapp_business_app', sentVia: null, ...patch },
  conversation: { id: 'zconv-1', participantId: '5511988887777', participantName: 'Maria' },
  account: { accountId: 'zacc-1', platform: 'whatsapp' },
});

scenarioTest('mensagem enviada pelo celular entra na conversa como fala do dono e tira a IA', async (s) => {
  const res = await post(s, doCelular('m1'));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const [contato] = s.backend.rows('contacts').filter((c) => c.org_id === s.orgId);
  assert.equal(contato.phone, '+5511988887777');
  const [conversa] = s.backend.rows('conversations').filter((c) => c.org_id === s.orgId);
  assert.deepEqual([conversa.status, conversa.ai_paused, conversa.zernio_conversation_id], ['human_active', true, 'zconv-1']);
  const [msg] = s.backend.rows('messages').filter((m) => m.org_id === s.orgId);
  assert.deepEqual([msg.direction, msg.sender_type, msg.content_type, msg.content, msg.meta_status, msg.zernio_message_id],
    ['outbound', 'owner', 'text', 'Oi, aqui é da equipe.', 'sent', 'wamid.m1']);
});

scenarioTest('a segunda mensagem do celular cai na mesma conversa, e o mesmo aviso repetido não duplica', async (s) => {
  await post(s, doCelular('m1'));
  await post(s, doCelular('m2', { text: 'Pode me mandar o CNPJ?' }));
  await post(s, { ...doCelular('m2'), id: 'evt-repetido' });
  assert.equal(s.backend.rows('conversations').filter((c) => c.org_id === s.orgId).length, 1);
  assert.deepEqual(s.backend.rows('messages').filter((m) => m.org_id === s.orgId).map((m) => m.content), ['Oi, aqui é da equipe.', 'Pode me mandar o CNPJ?']);
});

scenarioTest('message.sent que saiu da própria plataforma não vira mensagem nova', async (s) => {
  const res = await post(s, doCelular('m9', { source: 'cloud_api', sentVia: 'api' }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(s.backend.rows('messages').filter((m) => m.org_id === s.orgId).length, 0);
  assert.equal(s.backend.rows('conversations').filter((c) => c.org_id === s.orgId).length, 0);
});

const recebida = (id: string, sender: Row, patch: Row = {}): Row => ({
  id: `evt-${id}`, event: 'message.received',
  message: { id, platformMessageId: `wamid.${id}`, conversationId: 'zconv-9', platform: 'whatsapp', direction: 'incoming', text: 'Oi', attachments: [], sender, ...patch },
  conversation: { id: 'zconv-9', participantId: sender.id, participantName: sender.name },
  account: { accountId: 'acc-1', platform: 'whatsapp' },
});
const contatos = (s: Scenario) => s.backend.rows('contacts').filter((c) => c.org_id === s.orgId);
const BSUID = 'BR.13491208655302741918';

scenarioTest('mensagem do celular de quem esconde o número: o contato fica pelo identificador da Meta', async (s) => {
  const p = doCelular('m3'); Object.assign(p.conversation as Row, { participantId: BSUID, businessScopedUserId: BSUID });
  const res = await post(s, p);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(contatos(s).map((c) => [c.phone ?? null, c.whatsapp_user_id]), [[null, BSUID]]);
});

scenarioTest('aviso do celular sem telefone nem identificador é descartado sem criar contato', async (s) => {
  const p = doCelular('m4'); delete (p.conversation as Row).participantId;
  const res = await post(s, p);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(contatos(s).length, 0);
});

scenarioTest('status: o aviso acha a mensagem pelo id do WhatsApp, que é o devolvido no envio', async (s) => {
  s.backend.seed('messages', { id: crypto.randomUUID(), org_id: s.orgId, conversation_id: crypto.randomUUID(), direction: 'outbound', sender_type: 'ai', content_type: 'text', content: 'resposta', zernio_message_id: 'wamid.X', meta_status: 'sent' });
  const aviso = (event: string, extra: Row = {}): Row => ({
    id: `evt-${event}`, event, message: { id: 'interno-1', platformMessageId: 'wamid.X', platform: 'whatsapp', direction: 'outgoing' },
    conversation: { id: 'zconv-9' }, account: { accountId: 'acc-1', platform: 'whatsapp' }, ...extra,
  });
  const status = () => { const m = s.backend.rows('messages').find((r) => r.zernio_message_id === 'wamid.X')!; return [m.meta_status, m.error_reason ?? null]; };
  await post(s, aviso('message.delivered'));
  assert.deepEqual(status(), ['delivered', null]);
  await post(s, aviso('message.read'));
  assert.deepEqual(status(), ['read', null]);
  await post(s, aviso('message.failed', { error: { code: 131026, message: 'Message undeliverable' } }));
  assert.deepEqual(status(), ['failed', 'Message undeliverable']);
});

scenarioTest('mensagem gravada com o id antigo da Zernio não entra de novo', async (s) => {
  s.backend.seed('messages', { id: crypto.randomUUID(), org_id: s.orgId, conversation_id: crypto.randomUUID(), direction: 'inbound', sender_type: 'contact', content_type: 'text', content: 'Oi', zernio_message_id: 'r1' });
  await post(s, recebida('r1', { id: '5511988887777', phoneNumber: '+5511988887777', name: 'Maria' }));
  assert.equal(s.backend.rows('messages').filter((m) => m.org_id === s.orgId).length, 1);
});

scenarioTest('número oculto: o contato nasce sem telefone, e continua o mesmo quando o número aparece', async (s) => {
  await post(s, recebida('r1', { id: BSUID, phoneNumber: null, businessScopedUserId: BSUID, name: 'Maria' }));
  assert.deepEqual(contatos(s).map((c) => [c.phone ?? null, c.whatsapp_user_id, c.name]), [[null, BSUID, 'Maria']]);
  await post(s, recebida('r2', { id: '5511988887777', phoneNumber: '+5511988887777', businessScopedUserId: BSUID, name: 'Maria' }));
  assert.deepEqual(contatos(s).map((c) => [c.phone, c.whatsapp_user_id]), [['+5511988887777', BSUID]]);
  assert.deepEqual(s.backend.rows('messages').filter((m) => m.org_id === s.orgId).map((m) => m.zernio_message_id), ['wamid.r1', 'wamid.r2']);
});

scenarioTest('quem já tinha telefone e passa a esconder o número continua no mesmo contato', async (s) => {
  await post(s, recebida('r1', { id: '5511988887777', phoneNumber: '+5511988887777', businessScopedUserId: BSUID, name: 'Maria' }));
  await post(s, recebida('r2', { id: BSUID, phoneNumber: null, businessScopedUserId: BSUID, name: 'Maria' }));
  assert.deepEqual(contatos(s).map((c) => [c.phone, c.whatsapp_user_id]), [['+5511988887777', BSUID]]);
});

scenarioTest('troca de número: o contato é atualizado, e nunca toma o número de outra pessoa', async (s) => {
  const troca = (id: string, phoneNumber: string): Row => ({
    id, event: 'whatsapp.contact.identity_changed', account: { accountId: 'acc-1', platform: 'whatsapp' }, reason: 'user_changed_number',
    previous: { phoneNumber: '+5511988887777', businessScopedUserId: BSUID }, current: { phoneNumber, businessScopedUserId: `${BSUID}9` },
  });
  await post(s, recebida('r1', { id: '5511988887777', phoneNumber: '+5511988887777', businessScopedUserId: BSUID, name: 'Maria' }));
  s.backend.seed('contacts', { id: crypto.randomUUID(), org_id: s.orgId, name: 'Outra', phone: '+5511900000000' });
  await post(s, troca('e1', '+5511900000000'));
  const maria = () => contatos(s).find((c) => c.name === 'Maria')!;
  assert.deepEqual([maria().phone, maria().whatsapp_user_id], ['+5511988887777', `${BSUID}9`]);
  await post(s, { ...troca('e2', '+5511977776666'), previous: { phoneNumber: null, businessScopedUserId: `${BSUID}9` } });
  assert.equal(maria().phone, '+5511977776666');
});

scenarioTest('número com atendente fixo: a conversa respondida pelo celular fica com essa pessoa', async (s) => {
  const dono = crypto.randomUUID();
  const canal = s.backend.rows('channels').find((c) => c.org_id === s.orgId && c.zernio_account_id === 'zacc-1')!;
  canal.assigned_member = dono;
  await post(s, doCelular('m1'));
  const [conversa] = s.backend.rows('conversations').filter((c) => c.org_id === s.orgId);
  assert.deepEqual([conversa.status, conversa.ai_paused, conversa.assigned_to], ['human_active', true, dono]);
  assert.equal(typeof conversa.assigned_at, 'string');
});

scenarioTest('quem já é responsável pela conversa continua, mesmo com resposta pelo celular do dono do número', async (s) => {
  const dono = crypto.randomUUID();
  const outra = crypto.randomUUID();
  s.backend.rows('channels').find((c) => c.org_id === s.orgId && c.zernio_account_id === 'zacc-1')!.assigned_member = dono;
  await post(s, doCelular('m1'));
  const [conversa] = s.backend.rows('conversations').filter((c) => c.org_id === s.orgId);
  conversa.assigned_to = outra;
  await post(s, doCelular('m2', { text: 'Segue o que combinamos.' }));
  assert.equal(conversa.assigned_to, outra);
});

scenarioTest('sem atendente fixo no número, a conversa fica sem responsável', async (s) => {
  await post(s, doCelular('m1'));
  const [conversa] = s.backend.rows('conversations').filter((c) => c.org_id === s.orgId);
  assert.equal(conversa.assigned_to ?? null, null);
});

scenarioTest('tipo que o WhatsApp oficial não entrega: o aviso entra em português, e não como "[Unsupported message]"', async (s) => {
  const res = await post(s, recebida('u1', { id: '551130000000', name: 'Fixo' }, { text: '[Unsupported message]' }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const [msg] = s.backend.rows('messages').filter((m) => m.org_id === s.orgId);
  assert.equal(msg.content, '[mensagem de um tipo que o WhatsApp oficial não entrega; abra no celular para ver]');
});
