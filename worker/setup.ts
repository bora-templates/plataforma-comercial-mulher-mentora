// ============================================================================
//  Instalação pelo /setup, dentro do próprio Worker
//  ---------------------------------------------------------------------------
//  A pessoa informa só o token do Supabase, o e-mail e a senha. O resto sai da
//  Management API. O navegador chama uma rota por vez, porque no plano gratuito
//  do Cloudflare cada chamada tem limite de conexões e de processamento.
//
//  O token do Supabase vem em cada chamada e nunca é guardado. O que fica no
//  Registro são as chaves do projeto, no armazenamento do Worker.
//  Depois de `pronta`, todas as rotas daqui respondem 410.
// ============================================================================

export interface Registro {
  ref: string;
  url: string;
  chavePublica: string;
  chaveSecreta: string;
  cryptoKey: string;
  tokenInterno: string;
  pronta: boolean;
}

export interface Contexto {
  ler(): Promise<Registro | null>;
  gravar(r: Registro): Promise<void>;
  /** Arquivo gerado por scripts/monta-instalacao.mjs. */
  arquivo(caminho: string): Promise<string>;
}

interface Indice { migrations: string[]; funcoes: string[] }
type Corpo = Record<string, unknown>;

const API = 'https://api.supabase.com/v1';
const REF = /^[a-z0-9]{10,40}$/;
export const MIGRATIONS_POR_VEZ = 6;

export class Falha extends Error {
  status: number;
  tentarDeNovo: boolean;
  constructor(mensagem: string, status = 400, tentarDeNovo = false) {
    super(mensagem);
    this.status = status;
    this.tentarDeNovo = tentarDeNovo;
  }
}

const literal = (v: string) => `'${v.replaceAll("'", "''")}'`;

function hex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
}

function texto(corpo: Corpo, campo: string): string {
  const v = corpo[campo];
  return typeof v === 'string' ? v.trim() : '';
}

// ---- Management API do Supabase ---------------------------------------------

async function api<T>(token: string, caminho: string, init: { method?: string; json?: unknown; form?: FormData } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API}${caminho}`, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.json === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: init.form ?? (init.json === undefined ? undefined : JSON.stringify(init.json)),
    });
  } catch {
    throw new Falha('O Supabase não respondeu.', 503, true);
  }
  const bruto = await res.text();
  if (res.ok) return (bruto ? JSON.parse(bruto) : null) as T;

  let detalhe = bruto;
  try {
    const m = (JSON.parse(bruto) as { message?: unknown }).message;
    if (typeof m === 'string') detalhe = m;
  } catch { /* a resposta não era JSON */ }
  detalhe = detalhe.slice(0, 400);
  if (res.status === 401) throw new Falha('O Supabase não aceitou esse token. Confira se ele foi copiado inteiro.', 401);
  if (res.status === 403) throw new Falha(`Esse token não tem permissão para isso. ${detalhe}`, 403);
  if (res.status === 429) throw new Falha('O Supabase pediu para esperar um pouco.', 429, true);
  if (res.status >= 500) throw new Falha(`O Supabase está com instabilidade. ${detalhe}`, 503, true);
  throw new Falha(detalhe || `O Supabase recusou o pedido (${res.status}).`, 400);
}

const sql = <T = Record<string, unknown>>(token: string, ref: string, query: string) =>
  api<T[] | null>(token, `/projects/${ref}/database/query`, { method: 'POST', json: { query } }).then((r) => (Array.isArray(r) ? r : []));

// ---- Os dois controles de migration -----------------------------------------
// O /setup e o npm run db:push precisam concordar sobre o que já rodou: um lê
// public._bootstrap_state e o outro supabase_migrations.schema_migrations.

const TABELAS_DE_CONTROLE = `
CREATE TABLE IF NOT EXISTS public._bootstrap_state (
  step text PRIMARY KEY,
  completed_at timestamptz NOT NULL DEFAULT now(),
  metadata jsonb
);
ALTER TABLE public._bootstrap_state ENABLE ROW LEVEL SECURITY;
CREATE SCHEMA IF NOT EXISTS supabase_migrations;
CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
  version text PRIMARY KEY,
  name text,
  statements text[]
);
ALTER TABLE supabase_migrations.schema_migrations ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE supabase_migrations.schema_migrations ADD COLUMN IF NOT EXISTS statements text[];
`;

// A identidade do arquivo é a mesma de scripts/lib/migration-plan.mjs: a versão
// é o que vem antes do primeiro underscore.
function marcaDaMigration(arquivo: string): string {
  const base = arquivo.replace(/\.sql$/, '');
  const i = base.indexOf('_');
  const versao = i === -1 ? base : base.slice(0, i);
  const nome = i === -1 ? '' : base.slice(i + 1);
  return `
INSERT INTO public._bootstrap_state (step, metadata) VALUES (${literal(`migration:${arquivo}`)}, '{}'::jsonb) ON CONFLICT (step) DO NOTHING;
INSERT INTO supabase_migrations.schema_migrations (version, name, statements) VALUES (${literal(versao)}, ${literal(nome)}, ARRAY[]::text[]) ON CONFLICT (version) DO NOTHING;`;
}

async function pendentes(token: string, ref: string, indice: Indice): Promise<string[]> {
  const linhas = await sql<{ step: string }>(token, ref, `SELECT step FROM public._bootstrap_state WHERE step LIKE 'migration:%';`);
  const feitas = new Set(linhas.map((l) => l.step));
  return indice.migrations.filter((m) => !feitas.has(`migration:${m}`));
}

// ---- Chaves do projeto ------------------------------------------------------

interface Chave { name?: string; type?: string | null; api_key?: string | null }

async function chavesDoProjeto(token: string, ref: string): Promise<{ publica: string; secreta: string }> {
  const lista = (await api<Chave[]>(token, `/projects/${ref}/api-keys?reveal=true`)) ?? [];
  const achar = (tipo: string, prefixo: string) => {
    const dotipo = lista.filter((k) => k.type === tipo && k.api_key?.startsWith(prefixo));
    return (dotipo.find((k) => k.name === 'default') ?? dotipo[0])?.api_key ?? '';
  };
  const criar = async (tipo: 'publishable' | 'secret') => {
    const nova = await api<Chave>(token, `/projects/${ref}/api-keys?reveal=true`, {
      method: 'POST',
      json: { type: tipo, name: 'default', ...(tipo === 'secret' ? { secret_jwt_template: { role: 'service_role' } } : {}) },
    });
    if (!nova?.api_key) throw new Falha('O Supabase ainda está criando as chaves do projeto.', 503, true);
    return nova.api_key;
  };
  return {
    publica: achar('publishable', 'sb_publishable_') || (await criar('publishable')),
    secreta: achar('secret', 'sb_secret_') || (await criar('secret')),
  };
}

// ---- Rotas ------------------------------------------------------------------

async function projetos(token: string) {
  const [orgs, lista] = await Promise.all([
    api<{ id: string; slug?: string; name: string }[]>(token, '/organizations'),
    api<{ id: string; ref?: string; name: string; status?: string }[]>(token, '/projects'),
  ]);
  return {
    organizacoes: (orgs ?? []).map((o) => ({ id: o.slug ?? o.id, nome: o.name })),
    projetos: (lista ?? []).map((p) => ({ ref: p.ref ?? p.id, nome: p.name, ativo: p.status === 'ACTIVE_HEALTHY' })),
  };
}

async function criar(token: string, corpo: Corpo) {
  const organizacao = texto(corpo, 'organizacao');
  if (!organizacao) throw new Falha('Escolha a organização do Supabase.');
  const base = { name: 'Plataforma Comercial', organization_slug: organizacao, db_pass: hex(20) };
  const pedir = (regiao: unknown) =>
    api<{ id: string; ref?: string }>(token, '/projects', { method: 'POST', json: { ...base, region_selection: regiao } });
  let p: { id: string; ref?: string };
  try {
    p = await pedir({ type: 'specific', code: 'sa-east-1' });
  } catch (err) {
    // São Paulo sem vaga: o Supabase escolhe outra região das Américas.
    if (!(err instanceof Falha) || !/region|capacity/i.test(err.message)) throw err;
    p = await pedir({ type: 'smartGroup', code: 'americas' });
  }
  return { ref: p.ref ?? p.id };
}

async function iniciar(ctx: Contexto, token: string, corpo: Corpo) {
  const ref = texto(corpo, 'ref');
  if (!REF.test(ref)) throw new Falha('Projeto do Supabase inválido.');
  const projeto = await api<{ status?: string }>(token, `/projects/${ref}`);
  if (projeto?.status !== 'ACTIVE_HEALTHY') {
    if (/INACTIVE|PAUS|REMOVED|FAILED/.test(projeto?.status ?? '')) {
      throw new Falha('Esse projeto está pausado ou com erro. Reative no painel do Supabase ou escolha criar um novo.');
    }
    return { aguardar: true };
  }

  const atual = await ctx.ler();
  let cryptoKey = hex(32);
  let tokenInterno = `interno_${hex(32)}`;
  if (atual?.ref === ref) {
    // Retomada: as mesmas chaves, senão o que já foi cifrado não abre mais.
    ({ cryptoKey, tokenInterno } = atual);
  } else {
    const [achado] = await sql<{ plataforma: boolean; tabelas: number; pessoas: number }>(token, ref, `
      SELECT to_regnamespace('whatsapp_hub') IS NOT NULL AS plataforma,
             (SELECT count(*)::int FROM information_schema.tables
               WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> '_bootstrap_state') AS tabelas,
             (SELECT count(*)::int FROM auth.users) AS pessoas;`);
    if (!achado) throw new Falha('O banco ainda está subindo.', 503, true);
    if (achado.pessoas > 0 || (!achado.plataforma && achado.tabelas > 0)) {
      throw new Falha('Esse projeto do Supabase já tem dados. Para não misturar nada, escolha criar um projeto novo.');
    }
    if (achado.plataforma) {
      // Instalação que parou no meio em outro Worker: as chaves estão no cofre.
      const cofre = await sql<{ name: string; decrypted_secret: string }>(token, ref, `
        SELECT name, decrypted_secret FROM vault.decrypted_secrets
         WHERE name IN ('whatsapp_hub_encryption_key', 'whatsapp_hub_service_role_key');`);
      cryptoKey = cofre.find((c) => c.name === 'whatsapp_hub_encryption_key')?.decrypted_secret ?? cryptoKey;
      tokenInterno = cofre.find((c) => c.name === 'whatsapp_hub_service_role_key')?.decrypted_secret ?? tokenInterno;
      if (!/^[a-f0-9]{64}$/i.test(cryptoKey)) {
        throw new Falha('Esse projeto tem uma instalação antiga pela metade. Escolha criar um projeto novo.');
      }
    }
  }

  const chaves = await chavesDoProjeto(token, ref);
  await ctx.gravar({
    ref, url: `https://${ref}.supabase.co`, chavePublica: chaves.publica, chaveSecreta: chaves.secreta,
    cryptoKey, tokenInterno, pronta: false,
  });

  // Antes do banco de propósito: enquanto não existe dono, o primeiro usuário
  // criado vira dono, e o cadastro aberto não pode ficar exposto.
  await api(token, `/projects/${ref}/config/auth`, { method: 'PATCH', json: { disable_signup: true } });
  await api(token, `/projects/${ref}/secrets`, {
    method: 'POST',
    json: [{ name: 'CRYPTO_KEY', value: cryptoKey }, { name: 'TOKEN_INTERNO', value: tokenInterno }],
  });
  await sql(token, ref, TABELAS_DE_CONTROLE);
  const indice = await lerIndice(ctx);
  return { aguardar: false, migrations: indice.migrations.length, funcoes: indice.funcoes };
}

async function lerIndice(ctx: Contexto): Promise<Indice> {
  return JSON.parse(await ctx.arquivo('indice.json')) as Indice;
}

async function comecada(ctx: Contexto): Promise<Registro> {
  const r = await ctx.ler();
  if (!r) throw new Falha('A instalação ainda não começou.', 409);
  return r;
}

async function banco(ctx: Contexto, token: string) {
  const r = await comecada(ctx);
  const indice = await lerIndice(ctx);
  const faltam = await pendentes(token, r.ref, indice);
  const agora = faltam.slice(0, MIGRATIONS_POR_VEZ);
  for (const arquivo of agora) {
    const corpo = (await ctx.arquivo(`migrations/${arquivo}`))
      .replaceAll('__SUPABASE_URL__', r.url)
      .replaceAll('__SUPABASE_SERVICE_ROLE_KEY__', r.tokenInterno)
      .replaceAll('__WHATSAPP_HUB_ENCRYPTION_KEY__', r.cryptoKey);
    try {
      // A migration e a marca vão na mesma chamada: ou entram as duas, ou nenhuma.
      await sql(token, r.ref, `${corpo}\n${marcaDaMigration(arquivo)}`);
    } catch (err) {
      if (err instanceof Falha && !err.tentarDeNovo) throw new Falha(`Parou em ${arquivo}: ${err.message}`, err.status);
      throw err;
    }
  }
  return { feitas: indice.migrations.length - faltam.length + agora.length, total: indice.migrations.length };
}

async function funcao(ctx: Contexto, token: string, corpo: Corpo) {
  const r = await comecada(ctx);
  const nome = texto(corpo, 'nome');
  if (!(await lerIndice(ctx)).funcoes.includes(nome)) throw new Falha('Função desconhecida.');
  const form = new FormData();
  // verify_jwt desligado em todas: cada função confere quem chama, e o
  // verificador do Supabase não entende as chaves novas.
  form.append('metadata', JSON.stringify({ name: nome, entrypoint_path: 'index.ts', verify_jwt: false }));
  form.append('file', new Blob([await ctx.arquivo(`funcoes/${nome}.ts`)], { type: 'application/typescript' }), 'index.ts');
  await api(token, `/projects/${r.ref}/functions/deploy?slug=${encodeURIComponent(nome)}`, { method: 'POST', form });
  return { nome };
}

async function dono(r: Registro, token: string, email: string, senha: string): Promise<void> {
  const achar = async () =>
    (await sql<{ id: string }>(token, r.ref, `SELECT id FROM auth.users WHERE lower(email) = ${literal(email)} LIMIT 1;`))[0]?.id;
  const jaExiste = await achar();
  // Sem app_metadata no corpo de propósito: quando ele vem preenchido, o Auth
  // reescreve o que o gatilho gravou e o dono entra sem organização.
  const res = await fetch(`${r.url}/auth/v1/admin/users${jaExiste ? `/${jaExiste}` : ''}`, {
    method: jaExiste ? 'PUT' : 'POST',
    headers: { apikey: r.chaveSecreta, 'Content-Type': 'application/json' },
    body: JSON.stringify(jaExiste ? { password: senha } : { email, password: senha, email_confirm: true, user_metadata: { created_via: 'setup' } }),
  }).catch(() => null);
  if (!res || res.status >= 500 || res.status === 429) throw new Falha('O login do Supabase ainda está subindo.', 503, true);
  if (!res.ok) throw new Falha(`O Supabase recusou o e-mail ou a senha: ${(await res.text()).slice(0, 300)}`);

  const id = jaExiste ?? (await achar());
  if (!id) throw new Falha('O dono não apareceu no banco.', 503, true);
  await sql(token, r.ref, `
    INSERT INTO whatsapp_hub.app_users (user_id, org_id, role, is_super_admin, accepted_at)
    VALUES (${literal(id)}, whatsapp_hub.default_org_id(), 'admin', true, now())
    ON CONFLICT (user_id) DO UPDATE SET role = 'admin', is_super_admin = true, accepted_at = COALESCE(whatsapp_hub.app_users.accepted_at, now());
    UPDATE auth.users u
       SET raw_app_meta_data = COALESCE(u.raw_app_meta_data, '{}'::jsonb) || jsonb_build_object(
             'role', a.role::text, 'org_id', a.org_id::text, 'home_org_id', a.org_id::text, 'is_super_admin', a.is_super_admin)
      FROM whatsapp_hub.app_users a
     WHERE a.user_id = u.id AND u.id = ${literal(id)};`);
}

async function concluir(ctx: Contexto, token: string, corpo: Corpo, origem: string) {
  const r = await comecada(ctx);
  const email = texto(corpo, 'email').toLowerCase();
  const senha = typeof corpo.senha === 'string' ? corpo.senha : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Falha('Confira o e-mail.');
  if (!/^(?=.*[A-Za-z])(?=.*\d).{8,}$/.test(senha)) throw new Falha('A senha precisa de 8 caracteres ou mais, com letra e número.');

  const indice = await lerIndice(ctx);
  if ((await pendentes(token, r.ref, indice)).length) throw new Falha('O banco ainda não terminou.', 409);
  const noAr = new Set(((await api<{ slug: string }[]>(token, `/projects/${r.ref}/functions`)) ?? []).map((f) => f.slug));
  const falta = indice.funcoes.filter((f) => !noAr.has(f));
  if (falta.length) throw new Falha(`Faltou publicar: ${falta.join(', ')}.`, 409);

  await api(token, `/projects/${r.ref}/config/auth`, { method: 'PATCH', json: { site_url: origem, uri_allow_list: `${origem}/**` } });
  await dono(r, token, email, senha);
  await ctx.gravar({ ...r, pronta: true });
  return { url: r.url, chave: r.chavePublica };
}

// ---- Porta de entrada -------------------------------------------------------

function json(status: number, corpo: unknown): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export async function rotaDoSetup(request: Request, ctx: Contexto): Promise<Response> {
  const url = new URL(request.url);
  const rota = url.pathname.replace(/^\/api\/setup\//, '').replace(/\/+$/, '');
  try {
    if (request.method !== 'POST') throw new Falha('Use POST.', 405);
    if ((await ctx.ler())?.pronta) throw new Falha('Esta plataforma já está instalada.', 410);
    const corpo = (await request.json().catch(() => null)) as Corpo | null;
    if (!corpo || typeof corpo !== 'object') throw new Falha('Pedido inválido.');
    const token = texto(corpo, 'token');
    if (!/^sbp_\S{20,}$/.test(token)) throw new Falha('O token do Supabase começa com sbp_.', 400);

    const feito =
      rota === 'projetos' ? await projetos(token)
      : rota === 'criar' ? await criar(token, corpo)
      : rota === 'iniciar' ? await iniciar(ctx, token, corpo)
      : rota === 'banco' ? await banco(ctx, token)
      : rota === 'funcao' ? await funcao(ctx, token, corpo)
      : rota === 'concluir' ? await concluir(ctx, token, corpo, url.origin)
      : null;
    if (!feito) throw new Falha('Rota não encontrada.', 404);
    return json(200, { ok: true, ...feito });
  } catch (err) {
    if (err instanceof Falha) return json(err.status, { ok: false, mensagem: err.message, tentarDeNovo: err.tentarDeNovo });
    console.error(JSON.stringify({ event: 'setup_error', rota, message: err instanceof Error ? err.message : String(err) }));
    return json(500, { ok: false, mensagem: 'Erro interno na instalação.', tentarDeNovo: false });
  }
}
