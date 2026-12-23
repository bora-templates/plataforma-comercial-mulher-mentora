// ============================================================================
// whatsapp-profile
// ----------------------------------------------------------------------------
// Foto e textos do perfil comercial do número WhatsApp conectado pela Zernio.
// GET: qualquer usuário da org lê o perfil (inclui a URL da foto atual).
// POST multipart com `file` (JPEG ou PNG, até 4 MB): só admin troca a foto.
// POST JSON com { channelId, about, description, email, address, websites }: só admin
// troca os textos. Vai só o que foi enviado; o resto do perfil fica como está.
// ============================================================================

import { requireAdmin, requireOrgCaller, AuthError } from '../_shared/auth.ts';
import { getAdminClient } from '../_shared/supabase-admin.ts';
import { jsonResponse, preflight } from '../_shared/cors.ts';
import { ZERNIO_API_BASE_URL } from '../_shared/zernio.ts';
import { getChannelById, loadOrgZernioContext } from '../_shared/channels.ts';

const MAX_BYTES = 4 * 1024 * 1024;

// O canal escolhido precisa ser Zernio e da mesma org; o accountId sai dele.
async function contaDoCanal(orgId: string, channelId: string | null) {
  if (!channelId) throw new AuthError('Informe o número (channelId).', 400);
  const admin = getAdminClient();
  const canal = await getChannelById(admin, channelId);
  if (!canal || canal.org_id !== orgId || canal.provider !== 'zernio' || !canal.zernio_account_id) {
    throw new AuthError('Número não encontrado.', 404);
  }
  return loadOrgZernioContext(admin, orgId, canal.zernio_account_id);
}

// Limites da Meta: recado 139, descrição 512, e-mail 128, endereço 256, até 2 sites com http(s).
const LIMITES: Record<string, number> = { about: 139, description: 512, email: 128, address: 256 };
function perfilEnviado(p: Record<string, unknown>): { campos: Record<string, unknown> } | { erro: string } {
  const campos: Record<string, unknown> = {};
  for (const [k, max] of Object.entries(LIMITES)) {
    if (p[k] === undefined) continue;
    if (typeof p[k] !== 'string') return { erro: `O campo ${k} precisa ser texto.` };
    const v = (p[k] as string).trim();
    if (v.length > max) return { erro: `O campo ${k} passa de ${max} caracteres.` };
    if (k === 'email' && v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return { erro: 'O e-mail não parece válido.' };
    campos[k] = v;
  }
  if (p.websites !== undefined) {
    const sites = Array.isArray(p.websites) ? p.websites.map((x) => String(x).trim()).filter(Boolean) : null;
    if (!sites || sites.length > 2 || sites.some((x) => !/^https?:\/\/\S+$/.test(x) || x.length > 256)) {
      return { erro: 'Envie até 2 sites, cada um começando com http:// ou https://.' };
    }
    campos.websites = sites;
  }
  if (!Object.keys(campos).length) return { erro: 'Nada para mudar no perfil.' };
  return { campos };
}

async function lerResposta(res: Response): Promise<unknown> {
  const txt = await res.text();
  try { return JSON.parse(txt); } catch { return { raw: txt.slice(0, 500) }; }
}

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;

  try {
    if (req.method === 'GET') {
      const caller = await requireOrgCaller(req);
      const ctx = await contaDoCanal(caller.orgId, new URL(req.url).searchParams.get('channelId'));
      const url = `${ZERNIO_API_BASE_URL}/whatsapp/business-profile?accountId=${encodeURIComponent(ctx.accountId)}`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${ctx.apiKey}` } });
      const body = await lerResposta(res);
      return jsonResponse({ ok: res.ok, status: res.status, profile: body }, { status: res.ok ? 200 : 502 });
    }

    if (req.method !== 'POST') {
      return jsonResponse({ ok: false, error: 'Método não suportado' }, { status: 405 });
    }

    const caller = await requireAdmin(req);
    if ((req.headers.get('content-type') ?? '').includes('application/json')) {
      const pedido = await req.json() as Record<string, unknown>;
      const ctx = await contaDoCanal(caller.orgId, typeof pedido.channelId === 'string' ? pedido.channelId : null);
      const textos = perfilEnviado(pedido);
      if ('erro' in textos) return jsonResponse({ ok: false, error: textos.erro }, { status: 400 });
      const res = await fetch(`${ZERNIO_API_BASE_URL}/whatsapp/business-profile`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ctx.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: ctx.accountId, ...textos.campos }),
      });
      const body = await lerResposta(res);
      if (!res.ok) {
        console.error('whatsapp-profile textos recusados', res.status, body);
        return jsonResponse({ ok: false, status: res.status, error: 'A Zernio recusou os textos do perfil.', detail: body }, { status: 502 });
      }
      return jsonResponse({ ok: true, result: body }, { status: 200 });
    }
    const form = await req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) {
      return jsonResponse({ ok: false, error: 'Envie a imagem no campo "file".' }, { status: 400 });
    }
    if (!['image/jpeg', 'image/png'].includes(file.type)) {
      return jsonResponse({ ok: false, error: 'A foto precisa ser JPG ou PNG.' }, { status: 400 });
    }
    if (file.size > MAX_BYTES) {
      return jsonResponse({ ok: false, error: 'A foto precisa ter até 4 MB.' }, { status: 400 });
    }

    const canalId = form.get('channelId');
    const ctx = await contaDoCanal(caller.orgId, typeof canalId === 'string' ? canalId : null);
    const out = new FormData();
    out.append('file', file, file.name || 'perfil.jpg');
    out.append('accountId', ctx.accountId);
    const res = await fetch(
      `${ZERNIO_API_BASE_URL}/whatsapp/business-profile/photo?accountId=${encodeURIComponent(ctx.accountId)}`,
      { method: 'POST', headers: { Authorization: `Bearer ${ctx.apiKey}` }, body: out },
    );
    const body = await lerResposta(res);
    if (!res.ok) {
      console.error('whatsapp-profile foto recusada', res.status, body);
      return jsonResponse({ ok: false, status: res.status, error: 'A Zernio recusou a foto.', detail: body }, { status: 502 });
    }
    return jsonResponse({ ok: true, result: body }, { status: 200 });
  } catch (err) {
    if (err instanceof AuthError) {
      return jsonResponse({ ok: false, error: err.message }, { status: err.status });
    }
    console.error('whatsapp-profile error', err);
    return jsonResponse({ ok: false, error: err instanceof Error ? err.message : 'Erro interno' }, { status: 500 });
  }
});
