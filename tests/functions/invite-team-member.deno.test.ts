// Convite da equipe com o Resend ligado: o e-mail leva o MESMO link da tela.
import assert from 'node:assert/strict';
import { loadEdgeHandler, type Row } from './lib/fake-backend.ts';
import { newScenario } from './lib/scenario.ts';
import { encryptValue } from '../../supabase/functions/_shared/credentials.ts';

const handler = await loadEdgeHandler(new URL('../../supabase/functions/invite-team-member/index.ts', import.meta.url).href);

async function convidar(ligado: boolean, resend = () => Response.json({ id: '1' })) {
  const s = await newScenario();
  const real = globalThis.fetch;
  const emails: Row[] = [];
  globalThis.fetch = (async (r: RequestInfo | URL, i?: RequestInit) => {
    const url = String(r instanceof Request ? r.url : r);
    if (url === 'https://api.resend.com/emails') { emails.push(JSON.parse(String(i!.body))); return resend(); }
    if (url.includes('/auth/v1/user')) return Response.json({ id: 'u1', email: 'dona@loja.com', app_metadata: { role: 'admin', org_id: s.orgId } });
    if (url.includes('/admin/generate_link')) return Response.json({ id: 'u2', email: 'nova@loja.com', hashed_token: 'HASH', action_link: 'https://sb/x' });
    if (url.includes('/rpc/invite_target_state')) return Response.json('none');
    if (url.includes('/rpc/register_pending_invite')) return Response.json('token');
    return real(r, i);
  }) as typeof fetch;
  try {
    if (ligado) {
      for (const [key, v] of [['resend_api_key', 're_x'], ['email_remetente', 'Loja <acesso@loja.com>']]) {
        s.backend.seed('public.org_settings', { org_id: s.orgId, key, value_encrypted: await encryptValue(v) });
      }
    }
    const res = await handler(new Request('https://f.test/invite-team-member', {
      method: 'POST', headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nova@loja.com', role: 'operator', app_url: 'https://minha.plataforma.com' }),
    }));
    return { emails, body: await res.json() as Row };
  } finally { globalThis.fetch = real; s.done(); }
}
const o = { sanitizeOps: false, sanitizeResources: false };
const LINK = 'https://minha.plataforma.com/invite#convite=HASH';

Deno.test({ ...o, name: 'com o Resend: manda o mesmo link da tela', async fn() {
  const { emails, body } = await convidar(true);
  assert.deepEqual([body.ok, body.emailed, body.invite_link], [true, true, LINK]);
  assert.equal(emails.length, 1);
  assert.deepEqual(emails[0].to, ['nova@loja.com']);
  assert.ok(String(emails[0].text).includes(LINK));
} });
Deno.test({ ...o, name: 'o Resend recusou: o convite continua valendo pelo link, com o motivo', async fn() {
  const { body } = await convidar(true, () => Response.json({ message: 'API key is invalid' }, { status: 401 }));
  assert.deepEqual([body.ok, body.emailed, body.invite_link], [true, false, LINK]);
  assert.match(String(body.email_error), /não aceitou a chave/);
} });
Deno.test({ ...o, name: 'sem Resend: só o link, como antes', async fn() {
  const { emails, body } = await convidar(false);
  assert.deepEqual([emails.length, body.emailed, body.email_error, body.invite_link], [0, false, null, LINK]);
} });
