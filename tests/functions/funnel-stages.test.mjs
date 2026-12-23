import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stagesAhead } from '../../supabase/functions/_shared/funnel-stages.ts';

const stage = (id, position, extra = {}) => ({ id, name: id, position, is_won: false, is_lost: false, ai_criteria: 'x', ...extra });
const funil = [stage('chegou', 0, { ai_criteria: null }), stage('conversa', 1), stage('oferta', 2), stage('link', 4),
  stage('fechou', 5, { is_won: true }), stage('perdeu', 6, { is_lost: true })];
const ids = (current) => stagesAhead(funil, current).map((s) => s.id);

test('depois da oferta, "em conversa" deixa de ser opção', () => {
  assert.deepEqual(ids('oferta'), ['oferta', 'link', 'fechou', 'perdeu']);
});
test('card novo ou etapa desconhecida: todas as etapas com critério', () => {
  assert.deepEqual(ids('chegou'), ['conversa', 'oferta', 'link', 'fechou', 'perdeu']);
  assert.deepEqual(ids(null), ['conversa', 'oferta', 'link', 'fechou', 'perdeu']);
});
test('perda vale de qualquer etapa, mesmo se estiver antes no funil', () => {
  assert.ok(stagesAhead([stage('perdeu', 0, { is_lost: true }), stage('oferta', 2)], 'oferta').some((s) => s.id === 'perdeu'));
});
