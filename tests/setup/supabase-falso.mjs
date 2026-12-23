// Supabase de mentira para testar o /setup: a Management API responde em
// memória e o SQL roda num Postgres embutido (PGlite).
//   npm i --no-save @electric-sql/pglite @electric-sql/pglite-pgvector
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

export const TOKEN = `sbp_${'a'.repeat(40)}`;

export async function supabaseFalso({ chavesNovas = true } = {}) {
  const { PGlite } = await import('@electric-sql/pglite');
  const ext = async (p, n) => { try { return (await import(p))[n]; } catch { return null; } };
  const lista = {
    vector: (await ext('@electric-sql/pglite/vector', 'vector')) ?? (await ext('@electric-sql/pglite-pgvector', 'vector')),
    pgcrypto: await ext('@electric-sql/pglite/contrib/pgcrypto', 'pgcrypto'),
    uuid_ossp: await ext('@electric-sql/pglite/contrib/uuid_ossp', 'uuid_ossp'),
    pg_trgm: await ext('@electric-sql/pglite/contrib/pg_trgm', 'pg_trgm'),
    unaccent: await ext('@electric-sql/pglite/contrib/unaccent', 'unaccent'),
  };
  const db = new PGlite({ extensions: Object.fromEntries(Object.entries(lista).filter(([, v]) => v)) });
  await db.exec(readFileSync(new URL('./supabase-falso.sql', import.meta.url), 'utf8'));

  const e = {
    db, pedidos: [], projetos: [], funcoes: new Map(), segredos: {}, auth: {},
    chaves: [
      { name: 'anon', type: 'legacy', api_key: 'eyJanon' }, { name: 'service_role', type: 'legacy', api_key: 'eyJservice' },
      ...(chavesNovas ? [{ name: 'default', type: 'publishable', api_key: 'sb_publishable_x' }, { name: 'default', type: 'secret', api_key: 'sb_secret_x' }] : []),
    ],
    status: 'ACTIVE_HEALTHY', esperas: 0,
    /** (caminho, vez) => Response para simular falha. */
    falhar: null,
  };
  const ok = (v, status = 200) => new Response(JSON.stringify(v), { status });

  e.fetch = async (entrada, init = {}) => {
    const url = new URL(String(entrada));
    const metodo = init.method ?? 'GET';
    const p = url.pathname.replace(/^\/v1/, '');
    e.pedidos.push({ metodo, p, cabecalhos: init.headers ?? {} });
    const f = e.falhar?.(p, metodo, init);
    if (f) return f;

    if (p.startsWith('/auth/v1/admin/users')) {
      if (init.headers.apikey !== 'sb_secret_x' || init.headers.Authorization) return ok({ message: 'chave errada' }, 401);
      const b = JSON.parse(init.body);
      if (metodo === 'PUT') return ok({});
      await db.query('INSERT INTO auth.users (id, email, raw_user_meta_data, email_confirmed_at) VALUES ($1,$2,$3,now())',
        [randomUUID(), b.email, JSON.stringify(b.user_metadata)]);
      return ok({});
    }
    if (init.headers?.Authorization !== `Bearer ${TOKEN}`) return ok({ message: 'Unauthorized' }, 401);
    if (p === '/organizations') return ok([{ id: 'org-1', slug: 'org-1', name: 'Minha empresa' }]);
    if (p === '/projects' && metodo === 'GET') return ok(e.projetos);
    if (p === '/projects') {
      const novo = { id: 'projetodeteste', name: JSON.parse(init.body).name, status: 'COMING_UP' };
      e.projetos.push(novo);
      e.status = 'COMING_UP'; e.esperas = 2;
      return ok(novo, 201);
    }
    const rota = p.replace(/^\/projects\/[^/]+/, '');
    if (rota === '') {
      if (e.esperas-- <= 0) e.status = 'ACTIVE_HEALTHY';
      return ok({ status: e.status });
    }
    if (rota === '/api-keys' && metodo === 'GET') return ok(e.chaves);
    if (rota === '/api-keys') {
      const t = JSON.parse(init.body).type;
      const nova = { name: 'default', type: t, api_key: t === 'secret' ? 'sb_secret_x' : 'sb_publishable_x' };
      e.chaves.push(nova);
      return ok(nova, 201);
    }
    if (rota === '/config/auth') { Object.assign(e.auth, JSON.parse(init.body)); return ok({}); }
    if (rota === '/secrets') { for (const s of JSON.parse(init.body)) e.segredos[s.name] = s.value; return ok({}, 201); }
    if (rota === '/functions') return ok([...e.funcoes.keys()].map((slug) => ({ slug })));
    if (rota === '/functions/deploy') {
      e.funcoes.set(url.searchParams.get('slug'), await init.body.get('file').text());
      return ok({}, 201);
    }
    if (rota === '/database/query') {
      const sql = JSON.parse(init.body).query
        .replace(/CREATE EXTENSION IF NOT EXISTS\s+"?(pg_cron|pg_net|supabase_vault|vault|pgsodium)"?[^;]*;/gi, '');
      try {
        // Uma chamada é uma transação só, como na Management API.
        const r = await db.exec(/^\s*(BEGIN|COMMIT)\s*;/im.test(sql) ? sql : `BEGIN;${sql}\n;COMMIT;`);
        await db.exec('RESET ALL; RESET ROLE;');
        return ok(r.filter((x) => x.rows?.length).at(-1)?.rows ?? [], 201);
      } catch (err) {
        await db.exec('ROLLBACK').catch(() => {});
        await db.exec('RESET ALL; RESET ROLE;');
        return ok({ message: `Failed to run sql query: ERROR: ${err.code}: ${err.message}` }, 400);
      }
    }
    return ok({ message: `rota não simulada: ${metodo} ${p}` }, 404);
  };
  return e;
}
