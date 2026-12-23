// Vendas da Hotmart e da Eduzz num banco com todas as migrations.
//   npm i --no-save @electric-sql/pglite @electric-sql/pglite-pgvector && npm run test:setup
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { parseEduzzEvent } from '../../supabase/functions/_shared/eduzz.ts';
import { parseHotmartEvent } from '../../supabase/functions/_shared/hotmart.ts';

const pglite = await import('@electric-sql/pglite').catch(() => null);
const skip = pglite ? false : 'PGlite ausente: npm i --no-save @electric-sql/pglite @electric-sql/pglite-pgvector';
const { supabaseFalso } = await import('./supabase-falso.mjs');
let banco = null;
async function abre() {
  if (banco) return banco;
  const { db } = await supabaseFalso();
  for (const f of readdirSync('supabase/migrations').sort()) {
    // O PGlite não tem estas extensões; o supabase-falso.sql faz o papel delas.
    const sql = readFileSync(`supabase/migrations/${f}`, 'utf8').replace(/CREATE EXTENSION IF NOT EXISTS\s+"?(pg_cron|pg_net|supabase_vault|vault|pgsodium)"?[^;]*;/gi, '');
    try { await db.exec(/^\s*(BEGIN|COMMIT)\s*;/im.test(sql) ? sql : `BEGIN;${sql}\n;COMMIT;`); } catch (e) { throw new Error(`${f}: ${e.message}`); }
    await db.exec('RESET ALL; RESET ROLE;');
  }
  await db.exec("SET search_path TO whatsapp_hub, public");
  const { rows: [org] } = await db.query("INSERT INTO organizations (name, slug) VALUES ('Loja', 'loja-de-vendas') RETURNING id");
  await db.query('SELECT seed_org_pipelines($1)', [org.id]);
  const produto = async (name) => (await db.query('INSERT INTO products (org_id, name, price_full) VALUES ($1, $2, 100) RETURNING id', [org.id, name])).rows[0].id;
  banco = { db, org: org.id, plano: await produto('Plano'), bonus: await produto('Bônus') };
  return banco;
}
async function aplica(b, evento, extra = {}) {
  const { extras: _, ...e } = evento;
  const linha = { org_id: b.org, product_id: b.plano, ...e, ...extra };
  if (linha.extra_items) linha.extra_items = JSON.stringify(linha.extra_items);
  const k = Object.keys(linha);
  const { rows: [r] } = await b.db.query(`INSERT INTO hotmart_events (${k.join(', ')}) VALUES (${k.map((_, i) => `$${i + 1}`)}) RETURNING id`, Object.values(linha));
  return (await b.db.query('SELECT hotmart_apply($1) r', [r.id])).rows[0].r;
}
let n = 0;
const nomes = [];
const celular = (p) => { if (!nomes.includes(p)) nomes.push(p); return `1198888${1000 + nomes.indexOf(p)}`; };
const eduzz = (evento, fatura, pessoa, extra = {}) => parseEduzzEvent({ id: `ev${++n}`, event: evento, sentDate: '2026-12-20T15:00:00Z', data: {
  id: fatura, status: 'x', paidAt: '2026-12-20T15:00:00Z', buyer: { name: pessoa, email: `${pessoa.toLowerCase()}@loja.com`, cellphone: celular(pessoa) },
  price: { value: 100, currency: 'BRL' }, paymentMethod: 'pix', items: [{ productId: '1', name: 'Plano' }], ...extra } });
const card = async (b, pessoa) => (await b.db.query(`SELECT d.id, d.status, d.value::float v, d.lost_reason, d.origin_channel, s.name etapa, c.source, c.kind FROM deals d JOIN contacts c ON c.id = d.contact_id
  JOIN stages s ON s.id = d.stage_id WHERE c.org_id = $1 AND c.name = $2 ORDER BY d.created_at`, [b.org, pessoa])).rows;

test('Eduzz: Pix gerado, pago, avisado de novo e reembolsado', { skip }, async () => {
  const b = await abre();
  assert.equal(await aplica(b, eduzz('myeduzz.invoice_opened', 'F1', 'Ana')), 'pendente');
  assert.deepEqual((await card(b, 'Ana')).map((c) => [c.status, c.etapa, c.source, c.origin_channel]), [['open', 'Decidindo', 'eduzz', 'eduzz']]);
  assert.equal(await aplica(b, eduzz('myeduzz.invoice_paid', 'F1', 'Ana')), 'venda');
  assert.equal(await aplica(b, eduzz('myeduzz.invoice_paid', 'F1', 'Ana')), 'ja_registrada');
  let [c, ...outros] = await card(b, 'Ana');
  assert.deepEqual([c.status, c.v, c.etapa, c.kind, outros.length], ['won', 100, 'Fechou', 'cliente', 0]);
  assert.equal(await aplica(b, eduzz('myeduzz.invoice_refunded', 'F1', 'Ana', { refund: { type: 'partial' } })), 'registrado');
  assert.equal(await aplica(b, eduzz('myeduzz.invoice_refunded', 'F1', 'Ana', { refund: { type: 'common' } })), 'reembolso');
  [c] = await card(b, 'Ana');
  assert.deepEqual([c.status, c.lost_reason], ['lost', 'Reembolso na Eduzz']);
  const { rows } = await b.db.query('SELECT moved_by, reason FROM lead_stage_history WHERE deal_id = $1 AND moved_by = $2 ORDER BY created_at', [c.id, 'eduzz']);
  assert.ok(rows.some((r) => r.reason === 'Compra confirmada pela Eduzz') && rows.some((r) => r.reason === 'Reembolso ou contestação na Eduzz'));
});

test('Eduzz: order bump entra no card com o próprio valor, e o total continua o da fatura', { skip }, async () => {
  const b = await abre();
  assert.equal(await aplica(b, eduzz('myeduzz.invoice_paid', 'F2', 'Bianca'), { extra_items: [{ product_id: b.bonus, value: 20 }] }), 'venda');
  const [c] = await card(b, 'Bianca');
  const { rows } = await b.db.query('SELECT product_id, value::float v FROM deal_products WHERE deal_id = $1 ORDER BY v', [c.id]);
  assert.deepEqual([c.v, rows], [100, [{ product_id: b.bonus, v: 20 }, { product_id: b.plano, v: 80 }]]);
});

test('Eduzz: renovação da assinatura, contestação em análise e cartão em análise só ficam registrados', { skip }, async () => {
  const b = await abre();
  assert.equal(await aplica(b, eduzz('myeduzz.invoice_paid', 'F3', 'Clara'), { recurrence: 2 }), 'registrado');
  assert.equal(await aplica(b, eduzz('myeduzz.invoice_chargeback', 'F2', 'Bianca', { chargeback: { status: 'underReview' } })), 'registrado');
  assert.equal(await aplica(b, eduzz('myeduzz.invoice_opened', 'F4', 'Clara', { paymentMethod: 'creditCard' })), 'registrado');
  assert.equal((await card(b, 'Bianca'))[0].status, 'won');
  assert.equal((await card(b, 'Clara')).length, 0);
});

test('Eduzz: o teste da loja não cria contato, e a compra pelo link da IA acha a conversa', { skip }, async () => {
  const b = await abre();
  assert.equal(await aplica(b, eduzz('myeduzz.invoice_paid', 'F5', 'Teste', { buyer: { name: 'Teste', email: 'alice.johnson@example.com' } })), 'teste');
  const { rows: [ct] } = await b.db.query("INSERT INTO contacts (org_id, name, phone) VALUES ($1, 'Dora', '+5521999990000') RETURNING id", [b.org]);
  const { rows: [cv] } = await b.db.query('INSERT INTO conversations (org_id, contact_id) VALUES ($1, $2) RETURNING id', [b.org, ct.id]);
  const codigo = `wa-${cv.id.replace(/-/g, '').slice(0, 12)}`;
  assert.equal(await aplica(b, eduzz('myeduzz.invoice_paid', 'F6', 'Marido', { utm: { content: codigo } })), 'venda');
  assert.deepEqual((await card(b, 'Dora')).map((c) => c.status), ['won']);
  const { rows } = await b.db.query("SELECT grupo, origem, pagamento FROM sales_detail('2026-12-01', '2026-12-31') WHERE cliente = 'Dora'");
  assert.deepEqual(rows, [{ grupo: 'link', origem: 'WhatsApp da IA', pagamento: 'Pix' }]);
});

test('Hotmart continua igual, com o nome dela nos registros', { skip }, async () => {
  const b = await abre();
  const h = parseHotmartEvent({ id: 'h1', event: 'PURCHASE_APPROVED', data: { product: { id: 1, name: 'Plano' }, buyer: { name: 'Eva', email: 'eva@loja.com', checkout_phone: '31988887777' },
    purchase: { transaction: 'HP1', price: { value: 97, currency_value: 'BRL' }, payment: { type: 'PIX' }, approved_date: Date.parse('2026-12-20T15:00:00Z') } } });
  assert.equal(await aplica(b, h), 'venda');
  const [c] = await card(b, 'Eva');
  assert.deepEqual([c.status, c.v, c.source, c.origin_channel], ['won', 97, 'hotmart', 'hotmart']);
  const { rows } = await b.db.query("SELECT reason FROM lead_stage_history WHERE deal_id = $1 AND moved_by = 'hotmart'", [c.id]);
  assert.deepEqual(rows, [{ reason: 'Compra confirmada pela Hotmart' }]);
});
