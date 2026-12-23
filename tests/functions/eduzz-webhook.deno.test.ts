// eduzz-webhook de ponta a ponta: assinatura, teste do endereço, repetição e assinatura mensal.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { loadEdgeHandler, type Row, TEST_ENV } from './lib/fake-backend.ts';
import { newScenario, type Scenario } from './lib/scenario.ts';
import { encryptValue } from '../../supabase/functions/_shared/credentials.ts';

const handler = await loadEdgeHandler(new URL('../../supabase/functions/eduzz-webhook/index.ts', import.meta.url).href);

async function manda(s: Scenario, corpo: Row, chave: string | null = 'chave-da-eduzz'): Promise<{ status: number; body: Row }> {
  const slug = s.backend.rows('organizations').find((o) => o.id === s.orgId)!.slug;
  const raw = JSON.stringify(corpo);
  const res = await handler(new Request(`${TEST_ENV.SUPABASE_URL}/functions/v1/eduzz-webhook?org=${slug}`, {
    method: 'POST', body: raw, headers: chave ? { 'x-signature': createHmac('sha256', chave).update(raw).digest('hex') } : {},
  }));
  return { status: res.status, body: await res.json() as Row };
}
const paga = (id: string, fatura: string, extra: Row = {}): Row => ({
  id, event: 'myeduzz.invoice_paid', sentDate: '2026-12-20T15:00:00Z',
  data: { id: fatura, status: 'paid', paidAt: '2026-12-20T15:00:00Z', buyer: { name: 'Ana', email: 'ana@loja.com', cellphone: '11988887777' },
    price: { value: 100, currency: 'BRL' }, items: [{ productId: '984923', name: 'Plano', isBump: false }, { productId: '777', name: 'Bônus', isBump: true, price: { value: 20 } }], ...extra },
});
const avisos = (s: Scenario) => s.backend.rows('hotmart_events').filter((e) => e.org_id === s.orgId);

function cenario(name: string, fn: (s: Scenario) => Promise<void>): void {
  Deno.test({ name, sanitizeOps: false, sanitizeResources: false, async fn() {
    const s = await newScenario();
    try {
      s.backend.seed('public.org_settings', { org_id: s.orgId, key: 'eduzz_secret', value_encrypted: await encryptValue('chave-da-eduzz') });
      s.backend.seed('products', [
        { id: 'prod-1', org_id: s.orgId, name: 'Meu plano', checkout_url: 'https://chk.eduzz.com/984923', checkout_url_alt: null, hotmart_ids: [] },
        { id: 'prod-2', org_id: s.orgId, name: 'Bônus', checkout_url: null, checkout_url_alt: null, hotmart_ids: [] },
      ]);
      await fn(s);
    } finally { s.done(); }
  } });
}

cenario('aviso assinado: grava com o produto e o bump reconhecidos e aplica uma vez só', async (s) => {
  assert.deepEqual(await manda(s, paga('e1', '10')), { status: 200, body: { ok: true, result: 'aplicado' } });
  await manda(s, paga('e1', '10'));
  assert.equal(avisos(s).length, 1);
  const [a] = avisos(s);
  assert.deepEqual([a.event_id, a.event, a.transaction, a.product_id, a.extra_items], ['eduzz:e1', 'PURCHASE_APPROVED', 'eduzz:10', 'prod-1', [{ product_id: 'prod-2', value: 20 }]]);
});

cenario('sem assinatura, com chave errada ou sem chave salva: recusa e não grava', async (s) => {
  assert.equal((await manda(s, paga('e1', '10'), null)).status, 401);
  assert.equal((await manda(s, paga('e1', '10'), 'outra')).status, 401);
  assert.equal(avisos(s).length, 0);
});

cenario('teste do endereço responde antes de existir chave, e evento que não é de venda é ignorado', async (s) => {
  assert.equal((await manda(s, { id: 'p', event: 'ping', data: { message: 'ping' } }, null)).status, 200);
  assert.deepEqual((await manda(s, { id: 'k', event: 'myeduzz.contract_updated', data: {} })).body, { ok: true, result: 'ignorado' });
  assert.equal(avisos(s).length, 0);
});

cenario('assinatura mensal: a segunda fatura do mesmo contrato entra como renovação', async (s) => {
  await manda(s, paga('e1', '10', { contract: { id: 'c1' } }));
  await manda(s, paga('e2', '11', { contract: { id: 'c1' } }));
  await manda(s, paga('e3', '12', { contract: { id: 'c2' } }));
  assert.deepEqual(avisos(s).map((a) => a.recurrence), [1, 2, 1]);
});
