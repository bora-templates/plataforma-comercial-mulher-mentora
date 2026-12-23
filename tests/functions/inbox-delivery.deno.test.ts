// Entrega de mensagens e arquivos pela Zernio (_shared/inbox-delivery.ts e _shared/zernio.ts).
import assert from 'node:assert/strict';
import { newScenario, type Scenario } from './lib/scenario.ts';
import { getAdminClient } from '../../supabase/functions/_shared/supabase-admin.ts';
import { sendInboxWithResolve } from '../../supabase/functions/_shared/inbox-delivery.ts';
import { sendTemplateMessage, uploadMediaDirect } from '../../supabase/functions/_shared/zernio.ts';

function scenarioTest(name: string, fn: (s: Scenario) => Promise<void>): void {
  Deno.test({ name, sanitizeOps: false, sanitizeResources: false, async fn() {
    const s = await newScenario();
    try { await fn(s); } finally { s.done(); }
  } });
}
const calls = (s: Scenario) => s.backend.externalCalls.filter((c) => c.service === 'zernio');
const texto = (s: Scenario, phone: string | null) => {
  const lead = s.addLead({ phone, conversation: { zernio_conversation_id: null } });
  return { lead, envio: sendInboxWithResolve(getAdminClient(), {
    conversationRowId: lead.conversationId, orgId: s.orgId, channel: 'whatsapp', phone, instagramId: null, storedZernioConversationId: null,
  }, { text: 'Oi' }) };
};

scenarioTest('texto sem conversa guardada: acha a conversa do número na Zernio, com ou sem o nono dígito', async (s) => {
  s.backend.zernioConversations = [{ id: 'zconv-a', participantId: '5521900001111' }, { id: 'zconv-b', participantId: '551188887777' }];
  const { lead, envio } = texto(s, '+5511988887777');
  assert.match(String(await envio), /^wamid\./);
  assert.equal(s.backend.zernioMessages()[0].path, '/inbox/conversations/zconv-b/messages');
  assert.equal(s.backend.rows('conversations').find((c) => c.id === lead.conversationId)!.zernio_conversation_id, 'zconv-b');
});

scenarioTest('texto para quem nunca conversou: explica que precisa de modelo aprovado', async (s) => {
  await assert.rejects(texto(s, '+5511988887777').envio, /modelo aprovado/);
  assert.equal(s.backend.zernioPhoneTemplates().length, 0);
});

scenarioTest('modelo: usa a conversa conhecida; sem ela, ou se ela sumiu, manda pelo telefone', async (s) => {
  const base = { apiKey: 'k', accountId: 'a', phone: '+5511988887777', name: 'ola', language: 'pt_BR', values: ['Maria'] };
  const conhecida = await sendTemplateMessage({ ...base, conversationId: 'zconv-1' });
  assert.equal(conhecida.conversationId, 'zconv-1');
  assert.equal(s.backend.zernioPhoneTemplates().length, 0);
  const nova = await sendTemplateMessage({ ...base, conversationId: null });
  assert.match(String(nova.conversationId), /^zconv-/);
  assert.match(String(nova.messageId), /^wamid\./);
  s.backend.zernioSendError = { status: 404, error: 'Conversation not found' };
  await sendTemplateMessage({ ...base, conversationId: 'zconv-velha' });
  assert.deepEqual(s.backend.zernioPhoneTemplates().map((c) => [c.body.participantId, c.body.templateParams]), [['+5511988887777', ['Maria']], ['+5511988887777', ['Maria']]]);
  s.backend.zernioSendError = { status: 400, error: 'Required parameter is missing' };
  await assert.rejects(sendTemplateMessage({ ...base, conversationId: 'zconv-1' }), /Required parameter/);
});

scenarioTest('arquivo pequeno vai em formulário; o grande sobe direto, sem levar a chave', async (s) => {
  const envia = (mb: number, contentType: string) => uploadMediaDirect({ apiKey: 'segredo', bytes: new Uint8Array(mb * 1024 * 1024), filename: 'a', contentType });
  assert.equal(await envia(1, 'image/png'), 'https://media.zernio.test/pequeno');
  assert.equal(await envia(5, 'audio/ogg; codecs=opus'), 'https://media.zernio.test/grande');
  assert.deepEqual(calls(s).map((c) => [c.method, c.path]), [['POST', '/media/upload-direct'], ['POST', '/media/presign'], ['PUT', '/upload']]);
  assert.equal(calls(s)[1].body.contentType, 'audio/ogg');
  assert.deepEqual(calls(s)[2].body, { size: 5 * 1024 * 1024, contentType: 'audio/ogg', auth: null });
  await assert.rejects(envia(5, 'image/heic'), /até 4 MB/);
  await assert.rejects(envia(26, 'image/png'), /25/);
});
