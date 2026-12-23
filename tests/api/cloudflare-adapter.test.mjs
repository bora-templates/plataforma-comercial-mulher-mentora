// ============================================================================
// Adaptador do Cloudflare (worker/adapter.ts)
// ----------------------------------------------------------------------------
// Confere que as rotas de api/ recebem e devolvem a mesma coisa
// dentro do Worker, e que toda rota de api/ tem destino no Worker.
//
// Como rodar (Node 22.18+):
//   npm run test:api
// ============================================================================

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const mod = await import('../../worker/adapter.ts').catch(() => null);
const skip = mod ? false : 'este Node não importa TypeScript direto (precisa de 22.18+)';
const BASE = 'https://app.teste';

const post = (body, type = 'application/json') =>
  new Request(`${BASE}/api/x`, { method: 'POST', headers: { 'Content-Type': type, Authorization: 'Bearer abc' }, body });

test('POST entrega método, cabeçalho em minúscula e JSON lido', { skip }, async () => {
  let got;
  const r = await mod.runNodeHandler((req, res) => {
    got = req;
    res.status(201).json({ ok: true });
  }, post('{"a":1}'));
  assert.equal(got.method, 'POST');
  assert.equal(got.headers.authorization, 'Bearer abc');
  assert.deepEqual(got.body, { a: 1 });
  assert.equal(r.status, 201);
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(r.headers.get('cache-control'), 'no-store');
});

test('query simples vira texto e query repetida vira lista', { skip }, async () => {
  let got;
  await mod.runNodeHandler((req, res) => {
    got = req.query;
    res.status(200).end();
  }, new Request(`${BASE}/api/x?keys=a,b&t=1&t=2`));
  assert.deepEqual(got, { keys: 'a,b', t: ['1', '2'] });
});

test('binário sai intacto, com o tipo e o cache que a rota pediu', { skip }, async () => {
  const bytes = Buffer.from([0, 255, 10, 137, 80]);
  const r = await mod.runNodeHandler((req, res) => {
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.status(200).send(bytes);
  }, new Request(`${BASE}/api/x`));
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), bytes);
  assert.equal(r.headers.get('content-type'), 'image/png');
  assert.equal(r.headers.get('cache-control'), 'private, max-age=3600');
});

test('405 sem corpo, JSON inválido dá 400 e erro da rota dá 500 sem vazar a mensagem', { skip }, async () => {
  const vazio = await mod.runNodeHandler((req, res) => res.status(405).end(), new Request(`${BASE}/api/x`));
  assert.equal(vazio.status, 405);
  assert.equal(await vazio.text(), '');
  assert.equal((await mod.runNodeHandler(() => assert.fail('não devia rodar'), post('{ruim'))).status, 400);
  const log = console.error;
  console.error = () => {};
  const quebrou = await mod.runNodeHandler(() => { throw new Error('segredo'); }, post('{}'));
  console.error = log;
  assert.equal(quebrou.status, 500);
  assert.ok(!(await quebrou.text()).includes('segredo'));
});

test('roteador: rota conhecida e rota desconhecida', { skip }, async () => {
  const api = mod.createApiRouter({ '/api/ok': (req, res) => res.status(200).json({ ok: 1 }) });
  const status = async (p) => (await api(new Request(BASE + p))).status;
  assert.equal(await status('/api/ok'), 200);
  assert.equal(await status('/api/ok/'), 200);
  assert.equal(await status('/api/nada'), 404);
  assert.equal(await status('/api/constructor'), 404);
});

test('toda rota de api/ está em worker/index.ts', () => {
  const index = readFileSync('worker/index.ts', 'utf8');
  const rotas = readdirSync('api', { recursive: true })
    .filter((f) => f.endsWith('.ts'))
    .map((f) => `/api/${f.replace(/\\/g, '/').replace(/\.ts$/, '')}`);
  assert.ok(rotas.length >= 8);
  for (const rota of rotas) assert.ok(index.includes(`'${rota}'`), `${rota} não está em worker/index.ts`);
});
