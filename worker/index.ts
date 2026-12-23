// Entrada do Worker. O Cloudflare serve as telas (dist/) direto e só chama este
// arquivo em /api/* e /_instalacao/* (run_worker_first em wrangler.jsonc).
// Rota nova em api/ precisa entrar na lista abaixo.
import { DurableObject } from 'cloudflare:workers';
import channelRemove from '../api/channel-remove.js';
import credentials from '../api/credentials.js';
import email from '../api/email.js';
import health from '../api/health.js';
import recuperarSenha from '../api/recuperar-senha.js';
import uazapiConnect from '../api/uazapi-connect.js';
import zernioConnect from '../api/zernio-connect.js';
import zernioMedia from '../api/zernio-media.js';
import orgs from '../api/admin/orgs.js';
import switchOrg from '../api/admin/switch-org.js';
import { createApiRouter } from './adapter.js';
import { rotaDoSetup, type Registro } from './setup.js';

const fetchApi = createApiRouter({
  '/api/admin/orgs': orgs,
  '/api/admin/switch-org': switchOrg,
  '/api/channel-remove': channelRemove,
  '/api/credentials': credentials,
  '/api/email': email,
  '/api/health': health,
  '/api/recuperar-senha': recuperarSenha,
  '/api/uazapi-connect': uazapiConnect,
  '/api/zernio-connect': zernioConnect,
  '/api/zernio-media': zernioMedia,
});

// Guarda as chaves do projeto na conta de quem instalou. Nasce junto com o
// Worker, sem ninguém criar nada no painel, e continua lá nas publicações seguintes.
export class Instalacao extends DurableObject {
  async ler(): Promise<Registro | null> {
    return (await this.ctx.storage.get<Registro>('registro')) ?? null;
  }
  async gravar(r: Registro): Promise<void> {
    await this.ctx.storage.put('registro', r);
  }
}

interface Env {
  INSTALACAO: { idFromName(nome: string): unknown; get(id: unknown): Pick<Instalacao, 'ler' | 'gravar'> };
  ASSETS: { fetch(url: string): Promise<Response> };
}

// As rotas de api/ leem process.env. Quem preferir pode definir as quatro
// variáveis no painel do Cloudflare, e aí elas valem no lugar do que o /setup guardou.
let ativo: { url: string; chave: string } | null = null;

async function ativar(env: Env): Promise<typeof ativo> {
  if (ativo) return ativo;
  const e = process.env;
  if (e.SUPABASE_URL && e.SUPABASE_ANON_KEY && e.SUPABASE_SERVICE_ROLE_KEY && e.CRYPTO_KEY) {
    return (ativo = { url: e.SUPABASE_URL, chave: e.SUPABASE_ANON_KEY });
  }
  const r = await guarda(env).ler();
  if (!r?.pronta) return null;
  e.SUPABASE_URL = r.url;
  e.SUPABASE_ANON_KEY = r.chavePublica;
  e.SUPABASE_SERVICE_ROLE_KEY = r.chaveSecreta;
  e.CRYPTO_KEY = r.cryptoKey;
  return (ativo = { url: r.url, chave: r.chavePublica });
}

const guarda = (env: Env) => env.INSTALACAO.get(env.INSTALACAO.idFromName('unica'));

const json = (status: number, corpo: unknown) =>
  new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname, origin } = new URL(request.url);
    // SQL e funções usados só pelo /setup: ninguém de fora baixa.
    if (!pathname.startsWith('/api/')) return new Response('Não encontrado', { status: 404 });

    const agora = await ativar(env);
    if (pathname === '/api/config') {
      return json(200, agora ? { pronta: true, ...agora } : { pronta: false });
    }
    if (pathname.startsWith('/api/setup/')) {
      if (agora) return json(410, { ok: false, mensagem: 'Esta plataforma já está instalada.', tentarDeNovo: false });
      const g = guarda(env);
      return rotaDoSetup(request, {
        ler: () => g.ler(),
        gravar: (r) => g.gravar(r),
        arquivo: async (caminho) => {
          const res = await env.ASSETS.fetch(`${origin}/_instalacao/${caminho}`);
          if (!res.ok || (res.headers.get('content-type') ?? '').includes('text/html')) {
            throw new Error(`arquivo de instalação ausente: ${caminho}`);
          }
          return res.text();
        },
      });
    }
    if (!agora && pathname !== '/api/health') {
      return json(503, { success: false, message: 'A plataforma ainda não foi instalada. Abra /setup.' });
    }
    return fetchApi(request);
  },
};
