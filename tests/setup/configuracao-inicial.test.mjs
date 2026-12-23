// "Comece por aqui", na tela da IA, num banco com todas as migrations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const pglite = await import('@electric-sql/pglite').catch(() => null);
const skip = pglite ? false : 'PGlite ausente: npm i --no-save @electric-sql/pglite @electric-sql/pglite-pgvector';
const { supabaseFalso } = await import('./supabase-falso.mjs');

test('configuração inicial: só o administrador, uma vez, sem mexer na outra empresa', { skip }, async () => {
  const { db } = await supabaseFalso();
  for (const f of readdirSync('supabase/migrations').sort()) {
    const sql = readFileSync(`supabase/migrations/${f}`, 'utf8').replace(/CREATE EXTENSION IF NOT EXISTS\s+"?(pg_cron|pg_net|supabase_vault|vault|pgsodium)"?[^;]*;/gi, '');
    await db.exec(/^\s*(BEGIN|COMMIT)\s*;/im.test(sql) ? sql : `BEGIN;${sql}\n;COMMIT;`);
    await db.exec('RESET ALL; RESET ROLE;');
  }
  await db.exec('SET search_path TO whatsapp_hub, public');
  const q = async (sql, p) => (await db.query(sql, p)).rows;
  // O primeiro usuário vira administrador da empresa padrão, como na instalação.
  const [{ id: dona }] = await q("INSERT INTO auth.users (email) VALUES ('dona@loja.com') RETURNING id");
  const [{ org_id: org }] = await q('SELECT org_id FROM app_users WHERE user_id = $1', [dona]);
  const [{ id: outra }] = await q("INSERT INTO organizations (name, slug) VALUES ('Outra', 'outra') RETURNING id");
  await q('SELECT seed_org_defaults($1)', [outra]);
  const como = async (papel, sub, role) => {
    await q("SELECT set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claims', $2, false)", [sub, JSON.stringify({ sub, role: papel, app_metadata: { org_id: org, role } })]);
    await db.exec(`SET ROLE ${papel}`);
  };
  // Sem os gatilhos, que só deixam um administrador trocar o papel de alguém.
  const papel = async (r) => {
    await db.exec('SET session_replication_role = replica');
    await q('UPDATE app_users SET role = $1 WHERE user_id = $2', [r, dona]);
    await db.exec('SET session_replication_role = DEFAULT');
  };
  const chama = (...a) => q('SELECT configuracao_inicial($1, $2, $3, $4)', a);
  const certo = ['Clara', 'Loja Azul', 'Consultoria', '(11) 90000-0000'];

  await como('anon', '', 'admin');
  await assert.rejects(chama(...certo), /permission denied/);
  await db.exec('RESET ROLE');
  await papel('operator');
  await como('authenticated', dona, 'operator');
  await assert.rejects(chama(...certo), /Só o administrador/);
  await db.exec('RESET ROLE');
  await papel('admin');
  await como('authenticated', dona, 'admin');
  await assert.rejects(chama('Clara', ' ', 'Consultoria', '11900000000'), /Preencha os quatro/);
  await assert.rejects(chama('Clara', 'Loja', 'Consultoria', '123'), /Preencha os quatro/);
  await assert.rejects(chama('Clara', null, 'Consultoria', '11900000000'), /Preencha os quatro/);
  await chama(...certo);
  await chama(...certo);
  await db.exec('RESET ROLE');

  const [ia] = await q('SELECT test_mode, test_allowlist, variables FROM ai_agent_config WHERE org_id = $1', [org]);
  assert.deepEqual([ia.test_mode, ia.test_allowlist, ia.variables.nome_do_agente, ia.variables.nome_da_empresa], [true, ['(11) 90000-0000'], 'Clara', 'Loja Azul']);
  const etapas = await q("SELECT s.name, s.position, s.is_won FROM stages s JOIN pipelines p ON p.id = s.pipeline_id WHERE p.org_id = $1 AND p.kind = 'comercial' AND p.is_default ORDER BY s.position", [org]);
  const i = etapas.findIndex((e) => e.name === 'Recebeu o link');
  assert.equal(etapas.filter((e) => e.name === 'Recebeu o link').length, 1);
  assert.ok(etapas[i + 1].is_won);
  assert.equal(new Set(etapas.map((e) => e.position)).size, etapas.length);
  const modelos = await q('SELECT name, status, body, variables FROM templates WHERE org_id = $1 ORDER BY name', [org]);
  assert.deepEqual(modelos.map((m) => [m.name, m.status]), [['data_combinada', 'draft'], ['pagamento_aberto', 'draft'], ['pagamento_recusado', 'draft'], ['retorno_3_dias', 'draft']]);
  assert.match(modelos[3].body, /^Oi, \{\{1\}\}! Aqui é Clara, da equipe Loja Azul\. Você me perguntou sobre \{\{2\}\}/);
  assert.deepEqual(modelos[3].variables, { 1: 'Ana', 2: 'Consultoria' });
  const [ret] = await q('SELECT enabled, payment_enabled, num_nonnulls(return_template_id, last_template_id, payment_failed_template_id, payment_open_template_id) n FROM ai_follow_up_config WHERE org_id = $1', [org]);
  assert.deepEqual([ret.enabled, ret.payment_enabled, ret.n], [false, false, 4]);
  assert.equal((await q('SELECT 1 FROM templates WHERE org_id = $1', [outra])).length, 0);
});
