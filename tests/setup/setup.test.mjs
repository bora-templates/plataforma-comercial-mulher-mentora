// A instalação inteira pelo /setup, com o Supabase simulado.
//   npm run build && npm i --no-save @electric-sql/pglite @electric-sql/pglite-pgvector && npm run test:setup
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { rotaDoSetup, MIGRATIONS_POR_VEZ } from '../../worker/setup.ts';
import { planMigrations } from '../../scripts/lib/migration-plan.mjs';

const pglite = await import('@electric-sql/pglite').catch(() => null);
const skip = !pglite ? 'PGlite ausente: npm i --no-save @electric-sql/pglite @electric-sql/pglite-pgvector'
  : !existsSync('dist/_instalacao/indice.json') ? 'rode npm run build antes' : false;
const { supabaseFalso, TOKEN } = await import('./supabase-falso.mjs');
const indice = skip ? null : JSON.parse(readFileSync('dist/_instalacao/indice.json', 'utf8'));

async function cenario(opcoes) {
  const sb = await supabaseFalso(opcoes);
  globalThis.fetch = sb.fetch;
  let registro = null;
  const ctx = {
    ler: async () => registro, gravar: async (r) => { registro = r; },
    arquivo: async (c) => readFileSync(`dist/_instalacao/${c}`, 'utf8'),
  };
  const ir = async (rota, corpo = {}) => {
    const antes = sb.pedidos.length;
    const res = await rotaDoSetup(new Request(`https://loja.exemplo.workers.dev/api/setup/${rota}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN, ...corpo }),
    }), ctx);
    const r = { status: res.status, conexoes: sb.pedidos.length - antes, ...(await res.json()) };
    assert.ok(r.conexoes + MIGRATIONS_POR_VEZ <= 45, `${rota} fez ${r.conexoes} conexões; o plano gratuito aceita 50`);
    return r;
  };
  return { sb, ir, registro: () => registro, esquecer: () => { registro = null; } };
}
const DONO = { email: 'Dona@Exemplo.com', senha: 'segredo123' };
async function todoOBanco(ir) {
  for (;;) { const r = await ir('banco'); assert.equal(r.ok, true, r.mensagem); if (r.feitas === r.total) return; }
}
async function todasAsFuncoes(ir) {
  for (const nome of indice.funcoes) assert.equal((await ir('funcao', { nome })).ok, true);
}

test('do zero: cria o projeto, o banco, as funções e o dono', { skip }, async () => {
  const c = await cenario({ chavesNovas: false });
  assert.deepEqual((await c.ir('projetos')).organizacoes, [{ id: 'org-1', nome: 'Minha empresa' }]);
  const { ref } = await c.ir('criar', { organizacao: 'org-1' });
  let vezes = 0, r;
  do { r = await c.ir('iniciar', { ref }); vezes++; } while (r.aguardar);
  assert.ok(vezes > 1, 'esperou o projeto subir');
  assert.equal(c.sb.auth.disable_signup, true, 'cadastro aberto fechado antes do banco');
  await todoOBanco(c.ir);
  assert.equal((await c.ir('concluir', DONO)).status, 409, 'não conclui sem as funções');
  await todasAsFuncoes(c.ir);
  const fim = await c.ir('concluir', DONO);
  assert.deepEqual([fim.ok, fim.url, fim.chave], [true, 'https://projetodeteste.supabase.co', 'sb_publishable_x']);

  const { rows: [u] } = await c.sb.db.query('SELECT email, raw_app_meta_data m FROM auth.users');
  assert.equal(u.email, 'dona@exemplo.com');
  assert.equal(u.m.role, 'admin'); assert.equal(u.m.is_super_admin, true); assert.ok(u.m.org_id);
  assert.equal(c.sb.auth.site_url, 'https://loja.exemplo.workers.dev');

  // O cofre, o segredo das funções e o Registro falam a mesma língua.
  const { rows } = await c.sb.db.query('SELECT name, secret FROM vault.secrets');
  const cofre = Object.fromEntries(rows.map((x) => [x.name, x.secret]));
  assert.equal(cofre.whatsapp_hub_service_role_key, c.sb.segredos.TOKEN_INTERNO);
  assert.equal(cofre.whatsapp_hub_encryption_key, c.sb.segredos.CRYPTO_KEY);
  assert.equal(c.registro().cryptoKey, c.sb.segredos.CRYPTO_KEY);
  assert.equal(c.registro().chaveSecreta, 'sb_secret_x');
  assert.ok(!JSON.stringify(c.registro()).includes('sbp_'), 'o token do Supabase não fica guardado');

  // O db:push enxerga tudo aplicado.
  const col = async (q) => (await c.sb.db.query(q)).rows.map((x) => Object.values(x)[0]);
  const plano = planMigrations({
    files: indice.migrations, hubSchemaExists: true,
    versions: await col('SELECT version FROM supabase_migrations.schema_migrations'), steps: await col('SELECT step FROM public._bootstrap_state'),
  });
  assert.deepEqual([plano.pending, plano.missingVersions, plano.missingSteps, plano.blocked], [[], [], [], null]);

  // Base de conhecimento sem OpenAI: acha por palavra, sem acento e só da própria organização.
  const { rows: [{ id: org }] } = await c.sb.db.query('SELECT whatsapp_hub.default_org_id() id');
  const { rows: [kb] } = await c.sb.db.query("INSERT INTO whatsapp_hub.knowledge_base (org_id, name, type) VALUES ($1, 'Entrega', 'url') RETURNING id", [org]);
  for (const t of ['O preço da instalação é combinado na visita.', 'Entregamos em todo o Brasil.']) {
    await c.sb.db.query('INSERT INTO whatsapp_hub.knowledge_chunks (org_id, knowledge_base_id, content) VALUES ($1, $2, $3)', [org, kb.id, t]);
  }
  const buscar = async (texto, dona = org) => (await c.sb.db.query('SELECT content FROM whatsapp_hub.knowledge_search_palavras($1, 5, $2)', [texto, dona])).rows.map((x) => x.content);
  assert.deepEqual(await buscar('qual o preco da instalacao?'), ['O preço da instalação é combinado na visita.']);
  assert.deepEqual(await buscar('vocês entregam no brasil'), ['Entregamos em todo o Brasil.']);
  assert.deepEqual(await buscar('???'), []);
  assert.deepEqual(await buscar('preço', '00000000-0000-0000-0000-000000000099'), []);
  const { rows: [m] } = await c.sb.db.query("SELECT column_default d FROM information_schema.columns WHERE table_schema='whatsapp_hub' AND table_name='ai_agent_config' AND column_name='model'");
  assert.match(m.d, /gpt-6\.1-terra/);

  // Recuperação de senha: um pedido por minuto, cinco por hora, e nada para quem não existe.
  const pedir = async (e) => (await c.sb.db.query('SELECT whatsapp_hub.start_password_recovery($1) o', [e])).rows[0].o;
  const passar = (t) => c.sb.db.query(`UPDATE whatsapp_hub.password_recovery_requests SET last_at = last_at - interval '${t}', window_start = window_start - interval '${t}'`);
  assert.equal(await pedir('ninguem@exemplo.com'), null);
  assert.equal(await pedir(' DONA@exemplo.com '), org);
  assert.equal(await pedir('dona@exemplo.com'), null, 'de novo no mesmo minuto');
  for (let n = 2; n <= 5; n++) { await passar('2 minutes'); assert.equal(await pedir('dona@exemplo.com'), org, `pedido ${n}`); }
  await passar('2 minutes');
  assert.equal(await pedir('dona@exemplo.com'), null, 'sexto na mesma hora');
  await passar('1 hour');
  assert.equal(await pedir('dona@exemplo.com'), org, 'libera na hora seguinte');
  const { rows: [g] } = await c.sb.db.query("SELECT has_function_privilege('anon','whatsapp_hub.start_password_recovery(text)','execute') f, has_table_privilege('authenticated','whatsapp_hub.password_recovery_requests','select') t");
  assert.deepEqual([g.f, g.t], [false, false]);

  for (const rota of ['projetos', 'criar', 'iniciar', 'banco', 'concluir']) assert.equal((await c.ir(rota)).status, 410, rota);
});

test('queda no meio: retoma de onde parou, com as mesmas chaves', { skip }, async () => {
  const c = await cenario();
  await c.ir('iniciar', { ref: 'projetodeteste' });
  const chave = c.registro().cryptoKey;
  let n = 0;
  c.sb.falhar = (p) => (p.endsWith('/database/query') && ++n === 4 ? new Response('{"message":"x"}', { status: 429 }) : null);
  const caiu = await c.ir('banco');
  assert.deepEqual([caiu.ok, caiu.tentarDeNovo], [false, true]);
  c.sb.falhar = null;
  await c.ir('iniciar', { ref: 'projetodeteste' });
  assert.equal(c.registro().cryptoKey, chave);
  // Worker novo, sem memória: recupera as chaves do cofre.
  while ((await c.ir('banco')).feitas < 40);
  const interno = c.registro().tokenInterno;
  c.esquecer();
  assert.equal((await c.ir('iniciar', { ref: 'projetodeteste' })).ok, true);
  assert.deepEqual([c.registro().cryptoKey, c.registro().tokenInterno], [chave, interno]);
  await todoOBanco(c.ir);
});

test('não instala por cima de projeto com dados', { skip }, async () => {
  const c = await cenario();
  await c.sb.db.exec('CREATE TABLE public.clientes (id int)');
  const r = await c.ir('iniciar', { ref: 'projetodeteste' });
  assert.equal(r.ok, false); assert.match(r.mensagem, /já tem dados/);
  assert.equal(c.registro(), null); assert.deepEqual(c.sb.auth, {});
});

test('concluir duas vezes não cria dois donos', { skip }, async () => {
  const c = await cenario();
  await c.ir('iniciar', { ref: 'projetodeteste' });
  await todoOBanco(c.ir); await todasAsFuncoes(c.ir);
  let caiu = false;
  c.sb.falhar = (p, m, i) => (!caiu && String(i.body ?? '').includes('INSERT INTO whatsapp_hub.app_users') ? ((caiu = true), new Response('{}', { status: 500 })) : null);
  assert.equal((await c.ir('concluir', DONO)).tentarDeNovo, true);
  assert.equal((await c.ir('concluir', DONO)).ok, true);
  assert.equal((await c.sb.db.query('SELECT 1 FROM auth.users')).rows.length, 1);
});

test('token errado, senha fraca e rota desconhecida', { skip }, async () => {
  const c = await cenario();
  assert.equal((await c.ir('projetos', { token: `sbp_${'b'.repeat(40)}` })).status, 401);
  assert.equal((await c.ir('projetos', { token: 'qualquer' })).status, 400);
  assert.equal((await c.ir('banco')).status, 409);
  assert.equal((await c.ir('nada')).status, 404);
  await c.ir('iniciar', { ref: 'projetodeteste' });
  assert.equal((await c.ir('concluir', { ...DONO, senha: 'curta' })).status, 400);
  assert.equal((await c.ir('funcao', { nome: '../segredo' })).status, 400);
});
