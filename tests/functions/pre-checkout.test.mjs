import test from 'node:test';
import assert from 'node:assert/strict';
import { checkoutCode, originAllowed, parsePreCheckout, productByCheckout } from '../../supabase/functions/_shared/pre-checkout.ts';
import { duePayments } from '../../supabase/functions/_shared/payment-recovery.ts';

const products = [
  { id: 'pm', name: 'MBAV', checkout_url: 'https://pay.hotmart.com/A100000001B?checkoutMode=10', checkout_url_alt: 'https://pay.hotmart.com/A100000001B?off=abc12345', page_url: 'https://exemplo.com.br/produtos/completo-mbav', hotmart_ids: ['1'] },
  { id: 'esa', name: 'ESA', checkout_url: 'https://pay.hotmart.com/C200000002D?checkoutMode=10', checkout_url_alt: null, page_url: null, hotmart_ids: null },
];
const body = (over = {}) => ({ name: ' Ana  Souza ', phone: '21987654321', code: 'pc-0123456789ab', site: '', checkout: 'https://pay.hotmart.com/A100000001B?off=abc12345', ...over });

test('lê nome, celular com 55 e o produto do link', () => {
  assert.deepEqual(parsePreCheckout(body()), { name: 'Ana Souza', phone: '+5521987654321', siteCode: 'pc-0123456789ab', code: 'A100000001B', offer: 'abc12345' });
});
test('recusa robô, fixo, nome com endereço e link de outro site', () => {
  for (const over of [{ site: 'x' }, { phone: '2133334444' }, { phone: '123' }, { name: 'http://x.com' }, { name: '' }, { checkout: 'https://evil.com/A100000001B' }, { checkout: 'x' }]) {
    assert.equal(parsePreCheckout(body(over)), null, JSON.stringify(over));
  }
  assert.equal(parsePreCheckout(null), null);
  assert.equal(parsePreCheckout(body({ code: 'wa-0123456789ab' })).siteCode, null);
});
test('acha o produto pelo código e só aceita o site do catálogo', () => {
  assert.equal(productByCheckout(checkoutCode(body().checkout).code, products).id, 'pm');
  assert.equal(productByCheckout('Z999999999Z', products), null);
  assert.equal(originAllowed('https://exemplo.com.br', products), true);
  assert.equal(originAllowed('https://outro.com', products), false);
  assert.equal(originAllowed(null, products), false);
});
test('chama depois de 1 hora, e o aviso da Hotmart que vier depois manda', () => {
  const now = new Date('2026-12-19T20:00:00Z');
  const ev = (min, event, over = {}) => ({ id: event, event, result: 'pendente', contact_id: 'a', product_id: 'p', payment_type: null, recurrence: null, occurred_at: new Date(now - min * 60_000).toISOString(), ...over });
  assert.equal(duePayments([ev(50, 'PRE_CHECKOUT')], now).length, 0);
  assert.equal(duePayments([ev(61, 'PRE_CHECKOUT')], now)[0].kind, 'aberto');
  assert.equal(duePayments([ev(30, 'PRE_CHECKOUT'), ev(20, 'PURCHASE_BILLET_PRINTED', { payment_type: 'PIX' })], now).length, 0);
  assert.equal(duePayments([ev(30, 'PRE_CHECKOUT'), ev(10, 'PURCHASE_CANCELED', { payment_type: 'CREDIT_CARD' })], now).length, 0);
});
