import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askedToWait, greets, followUpTurn, followUpProblems, parseFollowUpDecision, parseLater, scheduleReturn, similarity, templateValues, pickTestimonial, overFollowUpLimit } from '../../supabase/functions/_shared/ai-follow-up.ts';

const config = { delay_minutes: [60, 300, 1320], start_hour: 8, end_hour: 21 };
const sp = (s) => new Date(`2026-12-${s}:00-03:00`);
const vez = (now, inbound, past = []) => followUpTurn({
  now: sp(now), timezone: 'America/Sao_Paulo', config, lastInboundAt: sp(inbound), lastReplyAt: sp(inbound),
  past: past.map(([step, decision, at]) => ({ step, decision, created_at: sp(at).toISOString() })),
});

test('tempo de cada toque', () => {
  assert.equal(vez('18T10:50', '18T10:00').wait, 'ainda não venceu');
  assert.equal(vez('18T11:00', '18T10:00').step, 1);
  assert.equal(vez('18T14:50', '18T10:00', [[1, 'enviar', '18T11:00']]).wait, 'ainda não venceu');
  assert.equal(vez('18T15:00', '18T10:00', [[1, 'enviar', '18T11:00']]).step, 2);
  assert.equal(vez('19T08:00', '18T10:00', [[1, 'enviar', '18T11:00'], [2, 'bloqueado', '18T15:00']]).step, 3);
  assert.equal(vez('19T09:00', '18T10:00', [[1, 'enviar', '18T11:00'], [2, 'enviar', '18T15:00'], [3, 'enviar', '19T08:00']]).wait, 'toques concluídos');
});
test('nada sai fora do horário, e de manhã os toques não saem em rajada', () => {
  assert.equal(vez('18T22:30', '18T21:20').wait, 'fora do horário');
  assert.equal(vez('19T07:59', '18T21:20').wait, 'fora do horário');
  assert.equal(vez('19T08:00', '18T21:20').step, 1);
  assert.equal(vez('19T08:10', '18T21:20', [[1, 'enviar', '19T08:00']]).wait, 'muito perto do toque anterior');
  assert.equal(vez('19T10:00', '18T21:20', [[1, 'enviar', '19T08:00']]).step, 2);
});
test('respeita a janela da Meta e o encerramento', () => {
  assert.equal(vez('19T09:40', '18T10:00').wait, 'janela da Meta fechou');
  assert.equal(vez('18T15:00', '18T10:00', [[1, 'encerrar', '18T11:00']]).wait, 'encerrado');
});
test('travas do texto', () => {
  const boa = 'O que pesa mais pra você hoje, começar as matérias do zero ou achar tempo pra estudar?';
  assert.deepEqual(followUpProblems(boa, []), []);
  for (const ruim of ['Fica R$ 297,00, fechou?', 'Segue https://pay.hotmart.com/x', 'Vou chamar alguém da equipe, pode ser?', 'A promoção acaba amanhã, bora?',
    'Oi, você ainda tá aí?', 'Aqui é a IA de novo, tudo bem?', 'Já começou? E o que trava?', 'x'.repeat(300), '',
    'Se quiser, posso te ajudar a montar um cronograma, quer tentar?',
    'Quer saber como organizar uma rotina mesmo começando do zero?']) {
    assert.ok(followUpProblems(ruim, []).length, ruim.slice(0, 40));
  }
  assert.ok(followUpProblems(boa, ['O que pesa mais pra você: começar as matérias do zero ou achar tempo pra estudar?']).length);
  assert.ok(similarity(boa, 'Quer garantir seu acesso?') < 0.2);
});
test('lê a decisão da IA', () => {
  assert.equal(parseFollowUpDecision('```json\n{"decisao":"aguardar","motivo":"vai pensar","mensagem":""}\n```').decisao, 'aguardar');
  assert.equal(parseFollowUpDecision('{"decisao":"talvez"}'), null);
  assert.equal(parseFollowUpDecision('nada'), null);
});
test('quem marcou outro momento fica em paz', () => {
  for (const t of ['só recebo dia 5', 'vou falar com a minha mãe e te falo', 'Vou pensar', 'amanhã eu te falo', 'pago semana que vem', 'agora não posso']) assert.ok(askedToWait(t), t);
  for (const t of ['a prova é dia 20?', 'quero', 'não sei nada do conteúdo', 'posso parcelar?', 'trabalho segunda a sexta']) assert.ok(!askedToWait(t), t);
});
test('não cita link que não mandou', () => {
  assert.ok(followUpProblems('Conseguiu abrir o link?', ['Quer garantir?']).length);
  assert.deepEqual(followUpProblems('Conseguiu abrir o link?', ['Segue: https://pay.hotmart.com/x']), []);
});
test('não repete a pergunta de duas opções', () => {
  const antes = ['O que mais te preocupa: entender o conteúdo ou conseguir manter uma rotina de estudos?'];
  assert.ok(followUpProblems('Pra você, o mais difícil seria entender as matérias ou manter uma rotina certinha pra estudar?', antes).length);
  assert.deepEqual(followUpProblems('O que pega mais é arrumar tempo?', antes), []);
});

const marca = (answer, now = '18T13:00', inbound = '18T12:00') => {
  const r = scheduleReturn({ answer: { data: null, hora: null, resumo: '', ...answer }, now: sp(now), lastInboundAt: sp(inbound), lastReplyAt: sp(inbound), timezone: 'America/Sao_Paulo', config });
  return [r.mode, r.at && new Date(r.at.getTime() - 3 * 3600_000).toISOString().slice(5, 16)];
};
test('momento combinado', () => {
  assert.deepEqual(marca({ tipo: 'data', data: '2026-12-19' }), ['combinado', '12-19T10:00']);
  assert.deepEqual(marca({ tipo: 'data', data: '2026-12-18', hora: '19:00' }), ['combinado', '12-18T19:00']);
  // Falou às 9h: amanhã às 10h a janela já fechou, então vai às 8h05.
  assert.deepEqual(marca({ tipo: 'data', data: '2026-12-19' }, '18T10:00', '18T09:00'), ['combinado', '12-19T08:05']);
  assert.deepEqual(marca({ tipo: 'data', data: '2027-01-05' }), ['equipe', '01-05T10:00']);
  assert.deepEqual(marca({ tipo: 'data', data: '2026-12-10' })[0], 'duvida');
  assert.deepEqual(marca({ tipo: 'chama' }), ['chama', null]);
  assert.deepEqual(marca({ tipo: 'pensar' }), ['duvida', '12-19T10:00']);
  // Falou às 23h: 22 horas depois cai às 21h, fora do horário, e recua para 20h30.
  assert.deepEqual(marca({ tipo: 'pensar' }, '19T08:00', '18T23:00'), ['duvida', '12-19T20:30']);
});
test('quem pediu tempo recebe no máximo um retorno', () => {
  const w = (now, mode, at, extra = []) => followUpTurn({ now: sp(now), timezone: 'America/Sao_Paulo', config, lastInboundAt: sp('18T12:00'), lastReplyAt: sp('18T12:00'),
    past: [{ step: 1, decision: 'aguardar', created_at: sp('18T13:00').toISOString(), return_mode: mode, return_at: at && sp(at).toISOString() }, ...extra] });
  assert.equal(w('18T18:00', 'duvida', '19T10:00').wait, 'a pessoa marcou outro momento');
  assert.deepEqual(w('19T10:00', 'duvida', '19T10:00'), { step: 2, mode: 'duvida' });
  assert.equal(w('19T10:10', 'duvida', '19T10:00', [{ step: 2, decision: 'enviar', created_at: sp('19T10:00').toISOString() }]).wait, 'toques concluídos');
  for (const m of ['chama', 'equipe', null]) assert.equal(w('19T10:00', m, '19T09:00').wait, 'a pessoa marcou outro momento');
});
test('lê o momento marcado', () => {
  assert.deepEqual(parseLater('{"tipo":"data","data":"2027-01-05","hora":null,"resumo":"VIP"}'), { tipo: 'data', data: '2027-01-05', hora: null, resumo: 'VIP' });
  assert.equal(parseLater('lixo').tipo, 'pensar');
});
test('variáveis do modelo', () => {
  assert.deepEqual(templateValues('Duda🤍♈️❤️', 'Plano Anual'), ['Duda', 'Plano Anual']);
  assert.deepEqual(templateValues('hugo leonardo', 'Consultoria'), ['Hugo', 'Consultoria']);
  assert.deepEqual(templateValues('11 90000-0000', null), ['tudo bem', 'o nosso atendimento']);
});

test('pagar à noite ou mais tarde é momento marcado', async () => {
  const { askedToWait } = await import('../../supabase/functions/_shared/ai-follow-up.ts');
  for (const t of ['a noite irei pagar', 'à noite eu pago', 'vou pagar hoje a noite', 'pago mais tarde', 'mais tarde eu compro', 'faço o pagamento essa noite']) assert.equal(askedToWait(t), true, t);
  for (const t of ['vocês atendem à noite?', 'só estudo de noite', 'quero pagar no cartão', 'posso estudar a noite?']) assert.equal(askedToWait(t), false, t);
});

test('não inventa aula demonstrativa', async () => {
  const { followUpProblems } = await import('../../supabase/functions/_shared/ai-follow-up.ts');
  assert.equal(followUpProblems('Quer ver antes alguma aula demonstrativa pra sentir como é?', []).length, 1);
  assert.equal(followUpProblems('Quer uma aula grátis antes?', []).length, 1);
  assert.equal(followUpProblems('As aulas começam do zero, isso te ajudaria?', []).length, 0);
});

test('quem espera algo de fora fica em paz', () => {
  for (const t of ['não tive, to só esperando me mandaram as informações do cartao de credito', 'tô aguardando meu pagamento cair']) assert.ok(askedToWait(t), t);
  for (const t of ['to esperando o link', 'estou aguardando sua resposta', 'tô esperando sair o edital', 'esperando vc mandar']) assert.ok(!askedToWait(t), t);
});
test('a primeira mensagem do dia cumprimenta', () => {
  const g = (now, last, hours, mode) => greets(hours, mode, { now: sp(now), timezone: 'America/Sao_Paulo', last: sp(last) });
  assert.ok(g('19T08:00', '18T20:31', 11));
  assert.ok(g('19T08:00', '18T23:50', 8));
  assert.ok(!g('18T11:00', '18T10:00', 1));
  // Já cumprimentou às 8h: o toque do meio-dia vai direto ao assunto.
  assert.ok(!g('19T13:00', '19T08:00', 17));
  assert.ok(g('18T20:30', '18T20:00', 1, 'combinado'));
});

// Conversas de 21/12: "vou esperar", "jajá" e "ainda hoje" são pedido de espera.
test('espera dita com outras palavras conta como pedido de retorno', async () => {
  const { askedToWait } = await import('../../supabase/functions/_shared/ai-follow-up.ts');
  for (const t of ['Vou esperar meu pai chegar pra pagar', 'Jajá vejo com mais calma', 'Ainda hoje consigo']) assert.equal(askedToWait(t), true, t);
  assert.equal(askedToWait('Vou esperar o link de vocês'), false);
});

test('depoimento do segundo retorno é o do produto do card, uma vez só', () => {
  const m = (label, usage_note) => ({ label, media_url: `u/${label}`, content_type: 'image', usage_note });
  const media = [
    m('mktd-tres-turmas', 'Marketing: classificado na EXC, no PRO e no MKTD'),
    m('exc-classificado', 'EXC: cliente classificado agradece'),
    m('marketing-temporario', 'Marketing temporário: cliente elogia este produto'),
    m('mbav-um-mes', 'MBAV: aprovado com 1 mês de estudo'),
    m('tabela-de-precos-exc', 'EXC: tabela de preços'),
  ];
  const de = (produto, sent = []) => pickTestimonial(media, [produto], new Set(sent))?.label ?? null;
  assert.equal(de('Completo Excel do Zero (EXC)'), 'exc-classificado');
  assert.equal(de('Completo MKTD Vendas Temporário'), 'marketing-temporario');
  assert.equal(de('Completo MBAR Vendas'), null);
  assert.equal(pickTestimonial(media, [], new Set()), null);
  assert.equal(de('Completo MBAV Vendas', ['u/exc-classificado']), null);
});

test('limite de retornos: 3 no dia e 6 em 7 dias', () => {
  const tz = 'America/Sao_Paulo';
  const now = new Date('2026-12-22T18:00:00-03:00');
  const at = (iso) => new Date(iso);
  const hoje = ['09', '11', '13'].map((h) => at(`2026-12-22T${h}:00:00-03:00`));
  assert.equal(overFollowUpLimit(hoje.slice(0, 2), now, tz), false);
  assert.equal(overFollowUpLimit(hoje, now, tz), true);
  // 23h de ontem em São Paulo já é dia 22 em UTC e não conta como hoje.
  assert.equal(overFollowUpLimit([at('2026-12-21T23:00:00-03:00'), ...hoje.slice(0, 2)], now, tz), false);
  const semana = [16, 17, 18, 19, 20, 21].map((d) => at(`2026-12-${d}T10:00:00-03:00`));
  assert.equal(overFollowUpLimit(semana, now, tz), true);
  assert.equal(overFollowUpLimit([at('2026-12-14T10:00:00-03:00'), ...semana.slice(1)], now, tz), false);
});
