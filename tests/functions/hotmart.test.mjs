// node --test tests/functions/hotmart.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { hotmartPhone, matchProduct, parseHotmartEvent, purchaseSituation, sameSecret } from '../../supabase/functions/_shared/hotmart.ts';

const ev = (patch = {}) => ({ ...parseHotmartEvent({ id: '1', event: 'PURCHASE_APPROVED', data: {} }), ...patch });
const products = [
  { id: 'pro', name: 'Plano Anual (PRO)', checkout_url: 'https://pay.hotmart.com/A100000001B?checkoutMode=10', checkout_url_alt: 'https://pay.hotmart.com/A100000001B?off=abc12345', hotmart_ids: ['555'] },
  { id: 'mat', name: 'Consultoria PRO', checkout_url: 'https://pay.hotmart.com/A100000002B?checkoutMode=10', checkout_url_alt: null, hotmart_ids: [] },
];

test('telefone da compra e do carrinho viram o mesmo número', () => {
  assert.equal(hotmartPhone('999999999', '31', 'BR'), '+5531999999999');
  assert.equal(hotmartPhone('31999999999', '31', 'BR'), '+5531999999999');
  assert.equal(hotmartPhone('5531999999999', null, 'BR'), '+5531999999999');
  assert.equal(hotmartPhone('(21) 98888-7777', '', null), '+5521988887777');
  assert.equal(hotmartPhone('351912345678', null, 'PT'), '+351912345678');
  assert.equal(hotmartPhone('99999', '31', 'BR'), null);
  assert.equal(hotmartPhone('', '31', 'BR'), null);
});

test('produto pelo número ligado, pela oferta, pelo link e pelo nome idêntico', () => {
  assert.equal(matchProduct(ev({ hotmart_product_id: '555' }), products), 'pro');
  assert.equal(matchProduct(ev({ offer_code: 'abc12345' }), products), 'pro');
  assert.equal(matchProduct(ev({ hotmart_product_id: '100000002' }), products), 'mat');
  assert.equal(matchProduct(ev({ product_name: 'CONSULTORIA  PRO' }), products), 'mat');
  assert.equal(matchProduct(ev({ product_name: 'PRO' }), products), null);
  assert.equal(matchProduct(ev({ product_name: 'Mentoria PRO', hotmart_product_id: '9', offer_code: 'zzz' }), products), null);
});

test('aviso sem dados não quebra e data absurda vira agora', () => {
  assert.equal(parseHotmartEvent(null), null);
  assert.equal(parseHotmartEvent({ event: 'X' }), null);
  const e = parseHotmartEvent({ id: 'a', event: 'PURCHASE_APPROVED', creation_date: 12345678, data: { purchase: { approved_date: 1231241434453 } } });
  assert.ok(Date.now() - new Date(e.occurred_at).getTime() < 5000);
});

test('situação: compra vence desistência e reembolso tira a compra', () => {
  const at = '2026-12-16T12:00:00Z';
  const sale = { event: 'PURCHASE_APPROVED', result: 'venda', product_name: 'VIP', transaction: 'T1', occurred_at: at };
  const cart = { event: 'PURCHASE_OUT_OF_SHOPPING_CART', result: 'pendente', product_name: 'VIP', transaction: null, occurred_at: at };
  assert.match(purchaseSituation([sale, cart]), /confirmou o pagamento de VIP em 16\/12/);
  assert.doesNotMatch(purchaseSituation([sale, cart]), /não concluiu/);
  assert.match(purchaseSituation([cart]), /não concluiu/);
  const back = { ...sale, event: 'PURCHASE_REFUNDED', result: 'reembolso' };
  assert.doesNotMatch(purchaseSituation([back, sale]), /confirmou/);
  assert.equal(purchaseSituation([]), '');
});

test('pedido de reembolso: a IA sabe o prazo da garantia e pergunta o motivo', () => {
  const sale = { event: 'PURCHASE_APPROVED', result: 'venda', product_name: 'EXC', transaction: 'T1', occurred_at: '2026-12-20T15:00:00Z' };
  const ask = { event: 'PURCHASE_PROTEST', result: 'registrado', product_name: 'EXC', transaction: 'T1', occurred_at: '2026-12-20T15:00:00Z', created_at: '2026-12-21T02:12:00Z' };
  const txt = purchaseSituation([ask, sale]);
  assert.match(txt, /pediu reembolso de EXC/);
  assert.match(txt, /no mesmo dia, dentro dos 7 dias/);
  assert.match(txt, /\[MOTIVO_REEMBOLSO:/);
  const late = purchaseSituation([{ ...ask, created_at: '2026-12-30T10:00:00Z' }, sale]);
  assert.match(late, /9 dias antes, fora dos 7 dias/);
  assert.match(purchaseSituation([sale, ask]), /pediu reembolso de EXC/);
  assert.match(purchaseSituation([ask]), /Não dá para saber a data da compra/);
  assert.equal(purchaseSituation([{ ...ask, result: 'teste' }]), '');
});

test('segredo só bate quando é idêntico', () => {
  assert.ok(sameSecret('abc', 'abc'));
  for (const [a, b] of [['', ''], ['abc', 'abd'], ['abcabc', 'abc'], ['', 'abc']]) assert.equal(sameSecret(a, b), false);
});

test('parcelado da Hotmart entra pelo total, e as parcelas seguintes como vieram', () => {
  const buy = (purchase) => parseHotmartEvent({ id: '1', event: 'PURCHASE_APPROVED', data: { purchase } }).amount;
  const payment = { type: 'HOTMART_INSTALLMENTS', installments_number: 12 };
  assert.equal(buy({ price: { value: 22.6 }, recurrence_number: 1, payment }), 271.2);
  assert.equal(buy({ price: { value: 22.6 }, recurrence_number: 4, payment }), 22.6);
  assert.equal(buy({ price: { value: 258.42 }, payment: { type: 'CREDIT_CARD', installments_number: 12 } }), 258.42);
  assert.equal(buy({ price: { value: 197 }, payment: { type: 'PIX' } }), 197);
  assert.equal(buy({ payment }), null);
});

test('código do link da IA volta no aviso da compra', () => {
  assert.equal(parseHotmartEvent({ id: '1', event: 'PURCHASE_APPROVED', data: { purchase: { origin: { sck: 'wa-fd957cb8215d' } } } }).origin_code, 'wa-fd957cb8215d');
  assert.equal(parseHotmartEvent({ id: '1', event: 'PURCHASE_APPROVED', data: { purchase: { origin: { xcod: 'x' } } } }).origin_code, null);
  assert.equal(parseHotmartEvent({ id: '1', event: 'PURCHASE_APPROVED', data: {} }).origin_code, null);
});
