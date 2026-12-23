import test from 'node:test';
import assert from 'node:assert/strict';
import { duePayments, paymentKind, paymentValues } from '../../supabase/functions/_shared/payment-recovery.ts';

const now = new Date('2026-12-18T20:00:00Z');
const ev = (min, over = {}) => ({
  id: String(min), event: 'PURCHASE_CANCELED', result: 'pendente', contact_id: 'a', product_id: 'p', payment_type: 'CREDIT_CARD',
  recurrence: null, occurred_at: new Date(now.getTime() - min * 60_000).toISOString(), ...over,
});

test('cartão, página abandonada e o que não é para chamar', () => {
  assert.equal(paymentKind(ev(1)), 'recusado');
  assert.equal(paymentKind(ev(1, { payment_type: 'PIX' })), 'aberto');
  assert.equal(paymentKind(ev(1, { event: 'PURCHASE_EXPIRED' })), 'aberto');
  assert.equal(paymentKind(ev(1, { event: 'PURCHASE_OUT_OF_SHOPPING_CART' })), 'aberto');
  assert.equal(paymentKind(ev(1, { event: 'PURCHASE_BILLET_PRINTED' })), null);
  assert.equal(paymentKind(ev(1, { event: 'PURCHASE_DELAYED' })), null);
  assert.equal(paymentKind(ev(1, { recurrence: 3 })), null);
});
test('duas tentativas viram um contato só, contado da última', () => {
  assert.deepEqual(duePayments([ev(50), ev(25)], now).map((d) => d.event.id), ['25']);
  assert.equal(duePayments([ev(50), ev(5)], now).length, 0);
});
test('gerou Pix depois da recusa: espera', () => {
  assert.equal(duePayments([ev(90), ev(40, { event: 'PURCHASE_BILLET_PRINTED', payment_type: 'PIX' })], now).length, 0);
});
test('espera, validade, curso fora do catálogo e já comprou', () => {
  assert.equal(duePayments([ev(40, { event: 'PURCHASE_EXPIRED' })], now).length, 0);
  assert.equal(duePayments([ev(37 * 60)], now).length, 0);
  assert.equal(duePayments([ev(60, { product_id: null })], now).length, 0);
  assert.equal(duePayments([ev(60, { result: 'ja_comprou' })], now).length, 0);
});
test('nome e curso no modelo', () => {
  assert.deepEqual(paymentValues('JOANA silva', ' Plano Anual '), ['Joana', 'Plano Anual']);
  assert.deepEqual(paymentValues(null, 'Consultoria'), ['tudo bem', 'Consultoria']);
});
