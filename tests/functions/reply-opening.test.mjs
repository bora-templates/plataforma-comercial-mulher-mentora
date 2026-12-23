import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanReplyOpening as limpa, namesInUse } from '../../supabase/functions/_shared/reply-opening.ts';

const casos = [
  // Conversas reais de 18/12.
  ['Legal você querer a Consultoria! O produto completo já prepara pra todas as matérias.', [], 'O produto completo já prepara pra todas as matérias.'],
  ['Show, começar do zero é super comum por aqui, Duda! O produto já traz as aulas bem passo a passo.', ['Duda'], 'O produto já traz as aulas bem passo a passo.'],
  ['Valeu por me contar, Hugo! Você já começou a estudar pra VIP ou tá começando agora?', ['hugo'], 'Você já começou a estudar pra VIP ou tá começando agora?'],
  ['Boa escolha, Pedro! Vou te mandar o link.', ['Pedro'], 'Vou te mandar o link.'],
  ['Pedro, o produto completo sai por R$ 297,00.', ['Pedro'], 'O produto completo sai por R$ 297,00.'],
  ['Show! 👏 Legal, Duda! o produto começa do zero.', ['Duda'], 'O produto começa do zero.'],
  ['Beleza, Pedro! O produto tá R$ 297,00 à vista.', ['Pedro'], 'O produto tá R$ 297,00 à vista.'],
  ['Fechado, te mando o link agora.', [], 'Te mando o link agora.'],
  // O que precisa ficar como está.
  ['Oi! Aqui é a IA, do time da Escola. Como posso te chamar?', [], null],
  ['Boa tarde! Aqui é a IA, do time da Escola.', [], null],
  ['Claro que dá pra começar do zero! O produto parte do básico.', [], null],
  ['Boa parte dos clientes começa sem base. O produto parte do básico.', [], null],
  ['Sim, tem 7 dias de garantia.', [], null],
  ['Valeu, Duda!', ['Duda'], null],
  ['Parabéns pela classificação, Ilanna! Você quer falar do seu acesso?', ['Ilanna'], null],
  ['Combinado, segunda a gente volta a falar então.', [], null],
  ['Dá pra parcelar no Pix. Quer que eu te mande o link?', ['Duda'], null],
  ['O produto completo tá R$ 297,00. Quer garantir?', [], null],
  // Conversa do Pablo, 20/12: o nome ficou solto no começo.
  ['Pablo. Amanhã a gente se fala, e o link do PRO fica aqui na conversa.', ['Pablo'], 'Amanhã a gente se fala, e o link do PRO fica aqui na conversa.'],
];
for (const [entrada, nomes, saida] of casos) {
  test(`abertura: ${entrada.slice(0, 48)}`, () => assert.equal(limpa(entrada, nomes), saida ?? entrada));
}
test('nomes em uso', () => {
  assert.deepEqual(namesInUse('Duda🤍', ['hugo', 'Sim', 'me chamo Ana']), ['Duda🤍', 'hugo', 'Ana']);
});
