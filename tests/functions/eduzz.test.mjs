// node --test tests/functions/eduzz.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { eduzzSignatureOk, parseEduzzEvent } from '../../supabase/functions/_shared/eduzz.ts';
import { matchProduct, purchaseSituation } from '../../supabase/functions/_shared/hotmart.ts';
import { checkoutUrl, hasPaymentLink, linkedProduct, splitPaymentLinks, tagPaymentLink } from '../../supabase/functions/_shared/sales-catalog.ts';
import { checkoutCode, productByCheckout } from '../../supabase/functions/_shared/pre-checkout.ts';

// Formato do exemplo oficial de developers.eduzz.com, com pessoa fictícia.
const fatura = (patch = {}, evento = 'myeduzz.invoice_paid') => ({
  id: 'ev1', event: evento, sentDate: '2026-12-20T15:00:00.000Z',
  data: {
    id: '12345678', status: 'paid', paymentMethod: 'creditCard', paidAt: '2026-12-20T14:00:00.000Z', createdAt: '2026-12-20T13:00:00.000Z',
    buyer: { name: 'Alice Johnson', email: 'Alice@Loja.com', phone: '1133334444', cellphone: '(11) 98888-7777', address: { country: 'Brasil' } },
    producer: { originSecret: 'nao-guardar' }, utm: { source: 'fb', medium: 'paid', campaign: 'natal', content: 'video1', term: null }, tracker: {},
    price: { currency: 'BRL', value: 301.5 }, paid: { currency: 'BRL', value: 330 },
    items: [
      { productId: '222', name: 'Bônus', price: { value: 50.5 }, isBump: true },
      { productId: '111', name: 'Plano Anual', price: { value: 251 }, coupon: { key: 'NATAL' }, isBump: false },
    ], ...patch,
  },
});
const evento = (e, patch) => parseEduzzEvent(fatura(patch, `myeduzz.invoice_${e}`));

test('fatura paga: produto principal, bump separado, valor da venda, telefone e origem do anúncio', () => {
  const e = parseEduzzEvent(fatura());
  assert.deepEqual([e.event_id, e.event, e.transaction, e.hotmart_product_id, e.product_name], ['eduzz:ev1', 'PURCHASE_APPROVED', 'eduzz:12345678', 'eduzz:111', 'Plano Anual']);
  assert.deepEqual([e.amount, e.currency, e.payment_type, e.coupon, e.occurred_at], [301.5, 'BRL', 'CREDIT_CARD', 'NATAL', '2026-12-20T14:00:00.000Z']);
  assert.deepEqual([e.buyer_name, e.buyer_email, e.buyer_phone], ['Alice Johnson', 'alice@loja.com', '+5511988887777']);
  assert.deepEqual(e.extras, [{ eduzz_id: 'eduzz:222', name: 'Bônus', value: 50.5 }]);
  assert.equal(e.origin_code, 'fb|paid|natal|video1|');
  assert.ok(!JSON.stringify(e).includes('nao-guardar'));
});

test('cada situação da fatura vira o evento que o funil conhece', () => {
  assert.equal(evento('opened', { paymentMethod: 'pix' }).event, 'PURCHASE_BILLET_PRINTED');
  assert.equal(evento('waiting_payment', { paymentMethod: 'bankslip' }).event, 'PURCHASE_BILLET_PRINTED');
  assert.equal(evento('opened', { paymentMethod: 'creditCard' }).event, 'PURCHASE_OPENED');
  assert.equal(evento('canceled').event, 'PURCHASE_CANCELED');
  assert.equal(evento('expired').event, 'PURCHASE_EXPIRED');
  assert.equal(evento('waiting_refund').event, 'PURCHASE_PROTEST');
  assert.equal(evento('refunded', { refund: { type: 'common' } }).purchase_status, 'paid');
  assert.equal(evento('refunded', { refund: { type: 'partial' } }).purchase_status, 'PARTIALLY_REFUNDED');
  assert.equal(evento('chargeback', { chargeback: { status: 'underReview' } }).event, 'DISPUTE_IN_REVIEW');
  assert.equal(evento('chargeback', { chargeback: { status: 'refunded' } }).event, 'PURCHASE_CHARGEBACK');
  assert.equal(evento('paid', { paymentMethod: 'installmentBankslip', bankSlipInstallment: { installmentNumber: 2 } }).recurrence, 2);
  assert.equal(parseEduzzEvent(fatura({}, 'myeduzz.contract_created')), 'ignorado');
  assert.equal(parseEduzzEvent({ id: 'x', event: 'ping', data: {} }), 'ping');
  assert.equal(parseEduzzEvent(null), null);
});

test('carrinho abandonado: produto, telefone, e cartão recusado separado de quem só saiu', () => {
  const carrinho = (patch = {}) => parseEduzzEvent({ id: 'c1', event: 'sun.cart_abandonment', data: {
    transactionId: 't1', customer: { name: 'Bia', email: 'bia@loja.com', phone: '+5511977776666' }, productId: ['111', '222'],
    tracker: { utmContent: 'wa-0123456789ab' }, lastStep: 'user_data', paymentMethod: 'creditCard', updatedAt: '2026-12-20T12:00:00Z', ...patch } });
  const c = carrinho();
  assert.deepEqual([c.event, c.hotmart_product_id, c.buyer_phone, c.origin_code, c.amount], ['PURCHASE_OUT_OF_SHOPPING_CART', 'eduzz:111', '+5511977776666', 'wa-0123456789ab', null]);
  assert.equal(carrinho({ lastStep: 'payment-failed' }).event, 'PURCHASE_CANCELED');
  assert.equal(carrinho({ lastStep: 'payment_success' }), 'ignorado');
  // O exemplo que a Eduzz manda no botão de teste não vira contato de verdade.
  assert.match(carrinho({ customer: { name: 'John Doe', email: 'johndoe@gmail.com', phone: '+5511999999999' } }).buyer_email, /^testecomprador/);
});

test('códigos do link: conversa da IA e pré-checkout em qualquer campo de rastreio', () => {
  assert.equal(evento('paid', { utm: { content: 'wa-0123456789ab' }, tracker: {} }).origin_code, 'wa-0123456789ab');
  assert.equal(evento('paid', { tracker: { code1: 'pc-0123456789ab' } }).site_code, 'pc-0123456789ab');
  assert.equal(evento('paid', { tracker: { code1: 'pc-0123456789ab' } }).origin_code, 'fb|paid|natal|video1|');
});

test('assinatura: hexadecimal ou base64, e nada passa sem ela', async () => {
  const corpo = JSON.stringify(fatura());
  const mac = (formato) => createHmac('sha256', 'chave').update(corpo).digest(formato);
  const hex = mac('hex');
  assert.equal(await eduzzSignatureOk(hex, corpo, 'chave'), true);
  assert.equal(await eduzzSignatureOk(mac('base64'), corpo, 'chave'), true);
  for (const [h, c, k] of [[hex, `${corpo} `, 'chave'], [hex, corpo, 'outra'], ['', corpo, 'chave'], [null, corpo, 'chave'], [hex, corpo, ''], [hex.slice(0, 10), corpo, 'chave']]) {
    assert.equal(await eduzzSignatureOk(h, c, k), false);
  }
});

const p = (patch) => ({ id: 'a', code: 'a', name: 'Plano Anual', is_active: true, hotmart_ids: [], checkout_url: 'https://chk.eduzz.com/984923', checkout_url_alt: null, page_url: 'https://loja.com',
  price_full: 100, price_promo: 80, promo_coupon: 'natal', promo_starts_at: null, promo_ends_at: null, ...patch });

test('produto: número ligado, link da Eduzz e nome; número igual da Hotmart não confunde', () => {
  const hot = p({ id: 'h', name: 'Outro', checkout_url: 'https://pay.hotmart.com/A984923B' });
  const e = (x) => ({ ...parseEduzzEvent(fatura()), product_name: 'z', ...x });
  assert.equal(matchProduct(e({ hotmart_product_id: 'eduzz:984923' }), [hot, p()]), 'a');
  assert.equal(matchProduct(e({ hotmart_product_id: 'eduzz:98492' }), [hot, p()]), null);
  assert.equal(matchProduct(e({ hotmart_product_id: '984923' }), [hot, p()]), 'h');
  assert.equal(matchProduct(e({ hotmart_product_id: 'eduzz:5' }), [p({ hotmart_ids: ['eduzz:5'] }), p({ id: 'b', hotmart_ids: ['5'] })]), 'a');
});

test('link da Eduzz: cupom do momento, mensagem separada e código da conversa', () => {
  const agora = new Date('2026-12-20T12:00:00Z');
  assert.equal(checkoutUrl('https://chk.eduzz.com/984923?cupom=velho', p(), agora), 'https://chk.eduzz.com/984923?cupom=natal');
  assert.equal(checkoutUrl('https://chk.eduzz.com/984923?cupom=velho', p({ promo_ends_at: '2026-12-01T00:00:00Z' }), agora), 'https://chk.eduzz.com/984923');
  assert.deepEqual(splitPaymentLinks('Segue o link:\nhttps://sun.eduzz.com/984923?cupom=natal'), ['Segue o link', 'https://sun.eduzz.com/984923?cupom=natal']);
  const url = new URL(tagPaymentLink('https://chk.eduzz.com/984923?cupom=natal', '01234567-89ab-cdef-0000-000000000000'));
  assert.deepEqual([url.searchParams.get('utm_content'), url.searchParams.get('trk'), url.searchParams.get('cupom')], ['wa-0123456789ab', 'wa-0123456789ab', 'natal']);
  assert.equal(tagPaymentLink('https://chk.eduzz.com.golpe.com/1', 'x'), 'https://chk.eduzz.com.golpe.com/1');
  assert.equal(hasPaymentLink('veja https://chk.eduzz.com/984923'), true);
  assert.equal(linkedProduct('veja https://chk.eduzz.com/984923?utm_content=1', [p()])?.id, 'a');
});

test('pré-checkout aceita o link da Eduzz', () => {
  assert.deepEqual(checkoutCode('https://chk.eduzz.com/984923?x=1'), { code: 'eduzz:984923', offer: null });
  assert.equal(checkoutCode('https://chk.eduzz.com.golpe.com/984923'), null);
  assert.equal(productByCheckout('eduzz:984923', [p()])?.id, 'a');
});

test('a IA sabe em qual loja a pessoa comprou', () => {
  const venda = { event: 'PURCHASE_APPROVED', result: 'venda', product_name: 'VIP', transaction: 'T', occurred_at: '2026-12-20T12:00:00Z' };
  assert.match(purchaseSituation([{ ...venda, event_id: 'eduzz:1' }]), /A Eduzz confirmou o pagamento de VIP/);
  assert.match(purchaseSituation([{ ...venda, event_id: '1' }]), /A Hotmart confirmou/);
});
