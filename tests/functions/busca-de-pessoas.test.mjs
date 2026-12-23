import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buscaDePessoa, tipoDePessoa } from '../../src/lib/busca-de-pessoas.ts';

test('telefone como aparece na tela é procurado só pelos números', () => {
  assert.match(buscaDePessoa('(21) 98888-0000'), /phone\.ilike\.%21988880000%/);
  assert.match(buscaDePessoa('21 98888'), /phone\.ilike\.%2198888%/);
});
test('nome e e-mail, sem caractere que quebra o filtro', () => {
  assert.equal(buscaDePessoa('Silva, (Ana)'), 'name.ilike.%Silva Ana%,email.ilike.%Silva Ana%');
  assert.equal(buscaDePessoa('  '), null);
});
test('cliente e lead', () => {
  assert.equal(tipoDePessoa('Cliente'), 'kind.eq.cliente');
  assert.equal(tipoDePessoa('Lead'), 'kind.is.null,kind.neq.cliente');
  assert.equal(tipoDePessoa(null), null);
});
