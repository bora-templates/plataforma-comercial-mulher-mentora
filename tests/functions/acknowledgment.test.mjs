import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isBareAcknowledgment, acknowledgmentNeedsNoReply } from '../../supabase/functions/_shared/acknowledgment.ts';

const fechou = 'Combinado, então é amanhã. Esse é o link do PRO para pagar no cartão. Quando concluir, me avisa por aqui.\nhttps://pay.hotmart.com/M1?sck=wa-1';
const perguntou = 'O link tá logo acima. Quer seguir com a compra agora?';

for (const t of ['ok', 'Okk', 'Combinado', 'combinado!', 'blz', 'Tá bom', 'obrigado', 'Muito obrigada!', 'valeu 👍', '👍', '🙏🙏', 'ok, obrigado', 'Show, valeu', 'certo kkk', 'Combinado obrigado']) {
  test(`confirmação: ${t}`, () => assert.equal(isBareAcknowledgment(t), true));
}
for (const t of ['sim', 'não', 'bom dia', 'amanhã', 'ok, amanhã eu compro', 'ok mas e o boleto?', 'Estaria fazendo processo agora, ok ?', 'ok, já paguei', 'combinado, mas meu cartão não voltou o limite', 'Quero o da EsSA']) {
  test(`não é só confirmação: ${t}`, () => assert.equal(isBareAcknowledgment(t), false));
}
test('Pablo, 20/12: "ok" depois do link sem pergunta fica sem resposta', () => {
  assert.equal(acknowledgmentNeedsNoReply('ok', fechou), true);
  assert.equal(acknowledgmentNeedsNoReply('Combinado', 'Combinado. O link do PRO continua aqui na conversa.'), true);
});
test('"ok" que responde a uma pergunta continua sendo respondido', () => {
  assert.equal(acknowledgmentNeedsNoReply('ok', perguntou), false);
});
test('sem fala nossa antes, responde', () => assert.equal(acknowledgmentNeedsNoReply('ok', null), false));
