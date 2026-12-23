// Catálogo da IA (supabase/functions/_shared/sales-catalog.ts) e nono dígito
// (_shared/phone-match.ts). Como rodar: npm run test:functions
import { test } from 'node:test';
import assert from 'node:assert/strict';

const c = await import('../../supabase/functions/_shared/sales-catalog.ts');
const { brazilPhoneVariants } = await import('../../supabase/functions/_shared/phone-match.ts');

const NOW = new Date('2026-12-15T12:00:00-03:00');
const produto = (patch = {}) => ({
  code: 'plano-anual', name: 'Plano Anual', category: 'Completos', audience: null, description: 'Matemática e Português.',
  price_full: 297, price_promo: 197, promo_name: 'Natal', promo_coupon: 'natal26', promo_starts_at: null, promo_ends_at: null,
  installments: 12, installment_factor: 0.0998, is_active: true,
  checkout_url: 'https://pay.hotmart.com/A100000001B?checkoutMode=10',
  checkout_url_alt: 'https://pay.hotmart.com/A100000001B?off=abc12345',
  page_url: 'https://exemplo.com.br/produtos/plano-anual', ...patch,
});

test('parcela bate com a página em todos os preços praticados', () => {
  for (const [preco, parcela] of [[197, 19.66], [297, 29.64], [147.75, 14.75], [222.75, 22.23], [185.25, 18.49], [347, 34.63], [557, 55.59], [797, 79.54], [97, 9.68]]) {
    assert.equal(c.installmentValue(produto({ price_full: preco, price_promo: null }), NOW), parcela, `preço ${preco}`);
  }
});

test('preço em texto, como o banco devolve numeric, funciona igual', () => {
  assert.equal(c.currentPrice(produto({ price_full: '297.00', price_promo: '197.00' }), NOW), 197);
});

test('promoção respeita começo e fim, e o cupom sai do link quando ela acaba', () => {
  const p = produto({ promo_ends_at: '2026-12-26T23:59:59-03:00' });
  const depois = new Date('2026-12-27T00:00:01-03:00');
  assert.equal(c.currentPrice(p, NOW), 197);
  assert.match(c.checkoutUrl(p.checkout_url, p, NOW), /offDiscount=natal26/);
  assert.equal(c.currentPrice(p, depois), 297);
  assert.doesNotMatch(c.checkoutUrl(p.checkout_url, p, depois), /offDiscount/);
  assert.equal(c.promoIsActive(produto({ promo_starts_at: '2026-12-20T00:00:00-03:00' }), NOW), false);
});

test('promoção maior ou igual ao preço cheio é ignorada', () => {
  assert.equal(c.promoIsActive(produto({ price_promo: 297 }), NOW), false);
});

test('catálogo traz preço, parcela, cupom e marcadores, e nunca o endereço', () => {
  const t = c.renderCatalog([produto(), produto({ code: 'velho', name: 'Antigo', is_active: false })], NOW);
  assert.match(t, /de R\$ 297,00 por R\$ 197,00 à vista, ou 12x de R\$ 19,66 no cartão/);
  assert.match(t, /\[LINK:plano-anual\].*\[BOLETO:plano-anual\]/);
  assert.match(t, /não diga quando acaba/);
  assert.doesNotMatch(t, /https?:/);
  assert.doesNotMatch(t, /Antigo/);
});

test('produto sem preço manda passar para a equipe, e sem boleto avisa', () => {
  const t = c.renderCatalog([produto({ price_full: null, price_promo: null, checkout_url_alt: null })], NOW);
  assert.match(t, /não cadastrado/);
  assert.match(t, /sem opção de boleto/);
});

test('marcador vira endereço, e código ou link inexistente volta como inválido', () => {
  const r = c.resolveLinkMarkers('Aqui: [LINK:plano-anual] e [boleto: PLANO-ANUAL]', [produto()], NOW);
  assert.deepEqual(r.invalid, []);
  assert.match(r.text, /checkoutMode=10&offDiscount=natal26 e https:\/\/pay\.hotmart\.com\/A100000001B\?off=abc12345&offDiscount=natal26/);
  const ruim = c.resolveLinkMarkers('[LINK:inventado] [BOLETO:plano-anual]', [produto({ checkout_url_alt: null })], NOW);
  assert.equal(ruim.invalid.length, 2);
});

test('link inventado é pego, e link do catálogo ou do prompt passa', () => {
  const trusted = 'Suporte: https://wa.me/5521999990000.';
  const bom = c.resolveLinkMarkers('[LINK:plano-anual]', [produto()], NOW).text;
  assert.deepEqual(c.foreignLinks(`${bom} ou https://wa.me/5521999990000!`, [produto()], NOW, trusted), []);
  assert.equal(c.foreignLinks('https://pay.hotmart.com/XYZ', [produto()], NOW, trusted).length, 1);
});

test('valor que a IA não recebeu é pego', () => {
  const t = c.renderCatalog([produto()], NOW);
  assert.deepEqual(c.unknownPrices('Sai por R$197 ou 12x de R$ 19,66', t), []);
  assert.deepEqual(c.unknownPrices('Consigo por R$ 150,00', t), ['150.00']);
  assert.deepEqual(c.unknownPrices('R$ 1.297', 'R$ 1.297,00'), []);
});

test('nono dígito: celular com e sem o 9, fixo e número de fora', () => {
  assert.deepEqual(brazilPhoneVariants('+5521999990000'), ['+5521999990000', '+552199990000']);
  assert.deepEqual(brazilPhoneVariants('+554891230000'), ['+554891230000', '+5548991230000']);
  assert.deepEqual(brazilPhoneVariants('+552133334444'), ['+552133334444']);
  assert.deepEqual(brazilPhoneVariants('+14155551234'), ['+14155551234']);
});

test('link de pagamento sai sozinho, depois do texto', async () => {
  const { splitPaymentLinks } = await import('../../supabase/functions/_shared/sales-catalog.ts');
  const u = 'https://pay.hotmart.com/T1L?checkoutMode=10&offDiscount=x';
  assert.deepEqual(splitPaymentLinks(`O link tá aqui:\n\n${u}\n\nMe avisa quando concluir, tá?`), ['O link tá aqui:\n\nMe avisa quando concluir, tá?', u]);
  assert.deepEqual(splitPaymentLinks(`Paga por aqui: ${u}.`), ['Paga por aqui', u]);
  assert.deepEqual(splitPaymentLinks(u), [u]);
  assert.deepEqual(splitPaymentLinks('Olha a página https://exemplo.com.br/x'), ['Olha a página https://exemplo.com.br/x']);
  assert.deepEqual(splitPaymentLinks(''), []);
});

test('link de pagamento leva o código da conversa e mantém o cupom', () => {
  const id = 'fd957cb8-215d-4fb1-bed5-ce2181d20925';
  const out = c.tagPaymentLink('https://pay.hotmart.com/A100000003B?checkoutMode=10&offDiscount=promo10', id);
  assert.equal(out, 'https://pay.hotmart.com/A100000003B?checkoutMode=10&offDiscount=promo10&sck=wa-fd957cb8215d');
  assert.equal(c.tagPaymentLink(out, id), out);
  assert.equal(c.tagPaymentLink('Segue o link', id), 'Segue o link');
  assert.equal(c.tagPaymentLink('https://exemplo.com/exc', id), 'https://exemplo.com/exc');
});

test('link de outro produto é barrado pelo último produto citado', () => {
  const lista = [
    produto({ code: 'mbav', name: 'Completo MBAV Vendas' }), produto({ code: 'mat-mbav', name: 'Matemática MBAV' }),
    produto({ code: 'exc', name: 'Completo Excel do Zero (EXC)' }), produto({ code: 'mat-exc', name: 'Matemática EXC' }),
    produto({ code: 'loja-sao-paulo', name: 'Completo Loja Virtual de São Paulo' }),
    produto({ code: 'loja-santos', name: 'Completo Loja Virtual de Santos' }),
  ];
  const ver = (resposta, falas) => c.wrongProductMarkers(resposta, falas, lista).markers;
  const historico = ['pode mandar o link do boleto', 'o total fica igual?', 'consigo parcelar o da MBAV no boleto?', 'quero o da EXC'];
  // O caso real de 19/12: histórico antigo de EXC, pedido atual de MBAV.
  assert.deepEqual(ver('Segue o link.\n[BOLETO:exc]', historico), ['[BOLETO:exc]']);
  assert.deepEqual(ver('Segue o link.\n[BOLETO:mbav]', historico), []);
  // A resposta que diz o nome do produto decide, e matemática do mesmo tema passa.
  assert.deepEqual(ver('Link do completo da EXC.\n[LINK:exc]', historico), []);
  assert.deepEqual(ver('Link do completo da EXC.\n[LINK:mbav]', historico), ['[LINK:mbav]']);
  assert.deepEqual(ver('Segue.\n[LINK:mat-mbav]', historico), []);
  // "são" da fala comum não é São Paulo, e conversa sem produto citado não barra nada.
  assert.deepEqual(ver('Segue.\n[LINK:loja-santos]', ['quais são as matérias?', 'quero a guarda de Angra']), []);
  assert.deepEqual(ver('Segue.\n[LINK:exc]', ['quero pagar agora']), []);
});

test('produto do link enviado: vale o último, com qualquer forma de pagamento', () => {
  const a = produto({ code: 'a', checkout_url: 'https://pay.hotmart.com/A1?checkoutMode=10', checkout_url_alt: 'https://pay.hotmart.com/A1?off=x' });
  const b = produto({ code: 'b', checkout_url: 'https://pay.hotmart.com/B2', checkout_url_alt: null });
  assert.equal(c.linkedProduct('Segue\nhttps://pay.hotmart.com/A1?off=x&offDiscount=natal26&sck=wa-1', [a, b]).code, 'a');
  assert.equal(c.linkedProduct('https://pay.hotmart.com/A1 ou https://pay.hotmart.com/B2?x=1', [a, b]).code, 'b');
  assert.equal(c.linkedProduct('sem link', [a, b]), null);
});
