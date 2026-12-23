// A mídia recebida pela Zernio exige a API Key (sem ela, 401 e a IA fica sem
// ouvir áudio nem ver imagem). A chave não pode sair para outro endereço.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchInboundMedia } from '../../supabase/functions/_shared/inbound-media.ts';

async function authSentTo(url, key) {
  const real = globalThis.fetch;
  let sent;
  globalThis.fetch = async (_u, init) => { sent = init.headers.Authorization; return new Response('ok'); };
  try { await fetchInboundMedia(url, key); } finally { globalThis.fetch = real; }
  return sent;
}

test('mídia da Zernio vai com a chave', async () => {
  assert.equal(await authSentTo('https://zernio.com/api/v1/whatsapp/media/1', 'k'), 'Bearer k');
});
test('outro endereço nunca recebe a chave', async () => {
  for (const url of ['https://zernio.com.golpe.test/api/v1/x', 'https://uazapi.test/a.ogg', 'http://zernio.com/api/v1/x']) {
    assert.equal(await authSentTo(url, 'k'), undefined, url);
  }
});
test('sem chave, baixa sem cabeçalho', async () => {
  assert.equal(await authSentTo('https://zernio.com/api/v1/whatsapp/media/1', null), undefined);
});
