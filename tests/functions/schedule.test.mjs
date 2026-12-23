// Horário da equipe com datas fechadas (supabase/functions/_shared/schedule.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildScheduleVars, closedOn } from '../../supabase/functions/_shared/schedule.ts';
import { businessHoursStatus } from '../../supabase/functions/_shared/follow-up-rules.ts';

const TZ = 'America/Sao_Paulo';
const dia = { enabled: true, start: '08:00', end: '17:30' };
const HORAS = { mon: dia, tue: dia, wed: dia, thu: dia, fri: dia, closed: [
  { from: '2027-01-01', to: '2027-01-01', name: 'Ano Novo' }, { from: '2026-12-25', to: '2026-12-25', name: 'Natal' },
] };
const em = (iso, h = HORAS) => buildScheduleVars(TZ, h, null, new Date(`${iso}-03:00`));

test('dia comum dentro do expediente, com o feriado que vem avisado', () => {
  const v = em('2026-12-21T10:00:00');
  assert.equal(v.dentro_do_horario, 'sim');
  assert.equal(v.agora, 'segunda, 21/12/2026, 10:00');
  assert.equal(v.horario_atendimento, 'segunda a sexta 08:00 às 17:30; fechado em 25/12 (Natal), e depois desse fechamento volta segunda, 28/12, às 08:00; fechado em 01/01 (Ano Novo), e depois desse fechamento volta segunda, 04/01, às 08:00');
});
test('Natal cai na sexta: fechado, e a equipe volta na segunda', () => {
  const v = em('2026-12-25T10:00:00');
  assert.equal(v.dentro_do_horario, 'não');
  assert.match(v.horario_atendimento, /fechado em 25\/12 \(Natal\), e depois desse fechamento volta segunda, 28\/12, às 08:00/);
  assert.doesNotMatch(v.horario_atendimento, /próxima abertura/);
});
test('recesso de vários dias: volta no primeiro dia útil depois dele', () => {
  const v = em('2026-12-22T10:00:00', { ...HORAS, closed: [{ from: '2026-12-21', to: '2027-01-03', name: 'Recesso' }] });
  assert.equal(v.dentro_do_horario, 'não');
  assert.match(v.horario_atendimento, /fechado de 21\/12 a 03\/01 \(Recesso\), e depois desse fechamento volta segunda, 04\/01, às 08:00$/);
});
test('antes de abrir volta hoje, e o fim de semana volta na segunda', () => {
  assert.match(em('2026-12-21T07:00:00').horario_atendimento, /a próxima abertura é hoje às 08:00$/);
  assert.match(em('2026-12-19T22:00:00').horario_atendimento, /a próxima abertura é segunda, 21\/12, às 08:00$/);
});
test('o dia vira à meia-noite de Brasília, e não às 21h', () => {
  assert.equal(em('2026-12-24T22:30:00').hoje, '24/12/2026');
  assert.equal(em('2026-12-25T00:10:00').dentro_do_horario, 'não');
});
test('follow-up também não sai em data fechada, e cadastro torto é ignorado', () => {
  assert.equal(businessHoursStatus(HORAS, TZ, new Date('2026-12-25T10:00:00-03:00')), 'closed');
  assert.equal(businessHoursStatus(HORAS, TZ, new Date('2026-12-24T10:00:00-03:00')), 'open');
  assert.equal(closedOn({ closed: [{ from: '2026-13', name: 'x' }, null, { from: '2026-12-30', to: '2026-12-01' }] }, '2026-12-25'), null);
  assert.equal(closedOn({ closed: 'x' }, '2026-12-25'), null);
});
