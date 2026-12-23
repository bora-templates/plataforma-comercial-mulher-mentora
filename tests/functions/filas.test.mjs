// Em que fila cada conversa entra no modelo novo da tela (src/novo/filas.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filaDe, foraDoPrazo, quemAtende } from '../../src/novo/filas.ts';

const IA = { is_active: true, active_whatsapp: true, active_instagram: false, test_mode: false, test_allowlist: [] };
const base = { status: 'ai_active', ai_paused: false, handoff_at: null, assigned_to: null, channel: 'whatsapp', provider: 'zernio', waitingSince: null, lastSender: 'ai', lastInboundAt: null };
const agora = Date.parse('2026-12-16T12:00:00Z');
const ha = (min) => new Date(agora - min * 60_000).toISOString();
const fila = (c, ia = IA, liberado = false) => {
  const x = { ...base, ...c };
  return filaDe(x, quemAtende(x, 'eu', ia, liberado), agora);
};
const humano = { status: 'human_active', ai_paused: true };

test('com a IA atendendo, a conversa fica com ela, tenha respondido ou não', () => {
  assert.equal(fila({}), 'atendente');
  assert.equal(fila({ waitingSince: ha(1), lastSender: 'contact' }), 'atendente');
});
test('IA sem responder há 5 minutos: alguém precisa olhar', () => {
  assert.equal(fila({ waitingSince: ha(5), lastSender: 'contact' }), 'vez');
});
test('quando a IA passa a conversa, ela precisa de resposta mesmo com a última mensagem sendo da IA', () => {
  assert.equal(fila({ ...humano, handoff_at: ha(1) }), 'vez');
  assert.equal(fila({ ...humano, handoff_at: ha(1), assigned_to: 'outra' }), 'colegas');
});
test('quem só assumiu uma conversa que a IA já respondeu não deve resposta', () => {
  assert.equal(fila({ ...humano, assigned_to: 'eu' }), 'colegas');
});
test('depois que a equipe responde, a conversa segue com a equipe', () => {
  assert.equal(fila({ ...humano, handoff_at: ha(9), assigned_to: 'eu', lastSender: 'operator' }), 'colegas');
  assert.equal(fila({ ...humano, assigned_to: 'eu', lastSender: 'contact', waitingSince: ha(1) }), 'vez');
});
test('canal desligado ou número fora do teste vem para a equipe', () => {
  const esperando = { waitingSince: ha(1), lastSender: 'contact' };
  assert.equal(fila({ ...esperando, channel: 'instagram' }), 'vez');
  assert.equal(fila(esperando, { ...IA, test_mode: true }, false), 'vez');
  assert.equal(fila(esperando, { ...IA, test_mode: true }, true), 'atendente');
});
test('fechada vence tudo', () => assert.equal(fila({ status: 'closed', waitingSince: ha(9) }), 'fechada'));
test('o prazo de 24 horas vale para o número oficial e para o Instagram', () => {
  const ontem = '2026-12-15T11:59:00Z';
  assert.equal(foraDoPrazo({ ...base, lastInboundAt: ontem }, agora), true);
  assert.equal(foraDoPrazo({ ...base, lastInboundAt: '2026-12-15T12:01:00Z' }, agora), false);
  assert.equal(foraDoPrazo({ ...base, lastInboundAt: ontem, provider: 'uazapi' }, agora), false);
  assert.equal(foraDoPrazo({ ...base, lastInboundAt: ontem, channel: 'instagram', provider: 'uazapi' }, agora), true);
});
