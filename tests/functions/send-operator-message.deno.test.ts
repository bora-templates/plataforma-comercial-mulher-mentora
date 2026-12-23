// Mensagem escrita pela equipe: o link de pagamento sai sozinho na segunda mensagem.
import assert from 'node:assert/strict';
import { loadEdgeHandler } from './lib/fake-backend.ts';
import { newScenario } from './lib/scenario.ts';

const handler = await loadEdgeHandler(new URL('../../supabase/functions/send-operator-message/index.ts', import.meta.url).href);
const LINK = 'https://pay.hotmart.com/M1?offDiscount=natal26';

async function enviar(content: string, is_private_note = false) {
  const s = await newScenario();
  const emCima = globalThis.fetch;
  globalThis.fetch = (async (r: RequestInfo | URL, i?: RequestInit) =>
    String(r instanceof Request ? r.url : r).includes('/auth/v1/user')
      ? Response.json({ id: 'u1', email: 'dona@loja.com', app_metadata: { role: 'admin', org_id: s.orgId } })
      : emCima(r, i)) as typeof fetch;
  try {
    const lead = s.addLead({ phone: '+5511988887777', conversation: { zernio_conversation_id: 'zconv-1' } });
    const res = await handler(new Request('https://f.test/send-operator-message', {
      method: 'POST', headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversation_id: lead.conversationId, content, is_private_note }),
    }));
    assert.equal(res.status, 200, await res.clone().text());
    return s.backend.rows('messages').filter((m) => m.conversation_id === lead.conversationId && m.direction === 'outbound' && m.sender_type === 'operator')
      .map((m) => [m.content, m.meta_status ?? null]);
  } finally { globalThis.fetch = emCima; s.done(); }
}

const teste = (name: string, fn: () => Promise<void>) => Deno.test({ name, sanitizeOps: false, sanitizeResources: false, fn });

teste('texto com link de pagamento vira duas mensagens, com o link por último', async () => {
  assert.deepEqual(await enviar(`Produto por R$ 297,00 à vista. O link para pagar é este:\n${LINK}`), [['Produto por R$ 297,00 à vista. O link para pagar é este', 'sent'], [LINK, 'sent']]);
});
teste('texto comum continua em uma mensagem só', async () => {
  assert.deepEqual(await enviar('Oi, tudo bem?'), [['Oi, tudo bem?', 'sent']]);
});
teste('nota da equipe não é dividida nem enviada', async () => {
  assert.deepEqual(await enviar(`anotar ${LINK}`, true), [[`anotar ${LINK}`, null]]);
});
