// Convite e recuperação de senha pelo Resend: rotas de api/ com Supabase e Resend
// de mentira.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readSender, renderEmail, inviteEmail, sendEmail } from '../../supabase/functions/_shared/email.ts';

Object.assign(process.env, { SUPABASE_URL: 'https://sb.test', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_x', CRYPTO_KEY: 'ab'.repeat(32) });
// As rotas importam ".js" que no disco é ".ts": monta como o Cloudflare monta.
const rota = async (arquivo) => {
  const r = await build({ entryPoints: [arquivo], bundle: true, write: false, platform: 'node', format: 'esm', packages: 'external' });
  const { writeFileSync, mkdirSync } = await import('node:fs');
  mkdirSync('tests/.artifacts', { recursive: true });
  const saida = `tests/.artifacts/${arquivo.replace(/\W/g, '_')}.mjs`;
  writeFileSync(saida, r.outputFiles[0].text);
  return (await import(`../../${saida}`)).default;
};
const recuperar = await rota('api/recuperar-senha.ts');
const config = await rota('api/email.ts');
const { encrypt } = await (async () => {
  const r = await build({ entryPoints: ['src/lib/credentials.ts'], bundle: true, write: false, platform: 'node', format: 'esm', packages: 'external' });
  const { writeFileSync } = await import('node:fs');
  writeFileSync('tests/.artifacts/cred.mjs', r.outputFiles[0].text);
  return import('../.artifacts/cred.mjs');
})();

const real = globalThis.fetch;
const logReal = console.error;
let sb;
beforeEach(() => {
  console.error = () => {};
  sb = { org: 'org-1', cofre: {}, emails: [], supabaseReset: [], links: [], resend: () => Response.json({ id: '1' }) };
  globalThis.fetch = async (u, i = {}) => {
    const url = new URL(u instanceof Request ? u.url : String(u));
    const body = typeof i.body === 'string' ? JSON.parse(i.body) : null;
    const p = url.pathname;
    if (url.hostname === 'api.resend.com') { assert.ok(new Headers(i.headers).get('user-agent')); sb.emails.push(body); return sb.resend(body); }
    if (p.endsWith('/rpc/start_password_recovery')) return Response.json(sb.org);
    if (p.endsWith('/admin/generate_link')) { sb.links.push(body); return Response.json({ id: '00000000-0000-4000-8000-000000000001', email: body.email, hashed_token: 'HASH', action_link: 'https://sb.test/x', verification_type: 'recovery' }); }
    if (p.endsWith('/auth/v1/recover')) { sb.supabaseReset.push({ ...body, redirect: url.searchParams.get('redirect_to') }); return Response.json({}); }
    if (p.endsWith('/auth/v1/user')) return Response.json({ id: '00000000-0000-4000-8000-000000000001', email: 'dona@loja.com', app_metadata: { role: sb.role ?? 'admin', org_id: 'org-1' } });
    if (p.endsWith('/admin/users/00000000-0000-4000-8000-000000000001')) return Response.json({ id: '00000000-0000-4000-8000-000000000001', email: 'dona@loja.com' });
    if (p.endsWith('/org_settings')) {
      const key = url.searchParams.get('key')?.replace('eq.', '');
      if (i.method === 'POST') { sb.cofre[body.key] = body.value_encrypted; return new Response(null, { status: 201 }); }
      if (i.method === 'DELETE') { delete sb.cofre[key]; return new Response(null, { status: 204 }); }
      return Response.json(sb.cofre[key] ? [{ value_encrypted: sb.cofre[key] }] : []);
    }
    throw new Error(`não simulado: ${url}`);
  };
});
afterEach(() => { globalThis.fetch = real; console.error = logReal; });
const ligar = () => { sb.cofre = { resend_api_key: encrypt('re_abcdefghijkl'), email_remetente: encrypt('Loja & Cia <acesso@loja.com>') }; };
const chamar = async (h, req) => {
  const r = { status: 200, body: null };
  const res = { status(c) { r.status = c; return res; }, json(b) { r.body = b; }, end() {} };
  await h({ method: 'POST', origin: 'https://minha.plataforma.com', headers: { authorization: 'Bearer t' }, ...req }, res);
  return r;
};

test('recuperação: o link sai pelo Resend, no endereço do próprio Worker', async () => {
  ligar();
  const r = await chamar(recuperar, { body: { email: ' Dona@Loja.com ', origin: 'https://golpe.com', redirect: 'https://golpe.com' } });
  assert.deepEqual(r, { status: 200, body: { ok: true } });
  assert.equal(sb.emails[0].from, 'Loja & Cia <acesso@loja.com>');
  assert.deepEqual(sb.emails[0].to, ['dona@loja.com']);
  assert.match(sb.emails[0].text, /https:\/\/minha\.plataforma\.com\/invite#recuperar=HASH/);
  assert.doesNotMatch(JSON.stringify(sb), /golpe/);
  assert.equal(sb.supabaseReset.length, 0);
});
test('recuperação: conta que não existe ou passou do limite recebe a mesma resposta, no mesmo tempo', async () => {
  ligar();
  const t0 = Date.now(); const existe = await chamar(recuperar, { body: { email: 'dona@loja.com' } }); const t1 = Date.now();
  sb.org = null;
  const nao = await chamar(recuperar, { body: { email: 'ninguem@loja.com' } }); const t2 = Date.now();
  assert.deepEqual(existe, nao);
  assert.equal(sb.emails.length, 1);
  assert.ok(Math.abs((t1 - t0) - (t2 - t1)) < 200, `${t1 - t0} x ${t2 - t1}`);
});
test('recuperação: sem Resend, ou com ele fora do ar, usa o e-mail do Supabase', async () => {
  await chamar(recuperar, { body: { email: 'dona@loja.com' } });
  ligar(); sb.resend = () => new Response('{}', { status: 500 });
  await chamar(recuperar, { body: { email: 'dona@loja.com' } });
  assert.equal(sb.supabaseReset.length, 2);
  assert.equal(sb.supabaseReset[0].redirect, 'https://minha.plataforma.com/invite');
});
test('recuperação: e-mail malformado é recusado sem tocar no banco', async () => {
  for (const email of ['', 'abc', 'a@b', 'a b@c.com', '<a@b.com>']) assert.equal((await chamar(recuperar, { body: { email } })).status, 400);
  assert.equal((await chamar(recuperar, { body: null })).status, 400);
});
test('ajustes: só guarda depois que o teste sai, e a chave não volta para a tela', async () => {
  const corpo = { chave: 're_abcdefghijkl', nome: 'Loja "A", <x>', email: 'Acesso@Loja.com' };
  sb.resend = () => Response.json({ name: 'validation_error', message: 'The loja.com domain is not verified.' }, { status: 403 });
  const ruim = await chamar(config, { body: corpo });
  assert.equal(ruim.status, 400); assert.match(ruim.body.message, /não foi verificado/); assert.deepEqual(sb.cofre, {});
  sb.resend = () => Response.json({ id: '1' });
  assert.deepEqual((await chamar(config, { body: corpo })).body, { ok: true, enviado_para: 'dona@loja.com' });
  assert.equal(sb.emails.at(-1).from, 'Loja A x <acesso@loja.com>');
  const ver = await chamar(config, { method: 'GET' });
  assert.deepEqual(ver.body, { ok: true, ligado: true, nome: 'Loja A x', email: 'acesso@loja.com' });
  assert.equal((await chamar(config, { body: { nome: 'Loja', email: 'oi@loja.com' } })).status, 200, 'troca o remetente com a chave já salva');
  await chamar(config, { method: 'DELETE' }); assert.deepEqual(sb.cofre, {});
});
test('ajustes: atendente não configura', async () => {
  sb.role = 'operator';
  for (const method of ['GET', 'POST', 'DELETE']) assert.equal((await chamar(config, { method })).status, 403);
});
test('cada recusa do Resend diz o que fazer', async () => {
  const s = { key: 're_x', name: 'Loja', address: 'a@loja.com' };
  for (const [status, message, esperado] of [
    [401, 'API key is invalid', /não aceitou a chave/], [403, 'You can only send testing emails to your own email address', /Verifique o seu domínio/],
    [429, 'rate_limit_exceeded', /um minuto/], [429, 'You have reached your daily email quota', /limite de e-mails/],
  ]) { sb.resend = () => Response.json({ message }, { status }); assert.match((await sendEmail(s, 'x@y.com', inviteEmail('L', 'https://x'))).reason, esperado); }
});
test('nome da empresa não vira HTML no e-mail, e remetente torto não vale', () => {
  const { html } = renderEmail('<img src=x>', inviteEmail('<script>alert(1)</script>', 'https://x/"onclick="'));
  assert.doesNotMatch(html, /<script|<img|"onclick/);
  for (const r of [null, '', 'sem email', '<a@b.com>']) assert.equal(readSender('re_x', r), null);
  assert.equal(readSender('', 'A <a@b.com>'), null);
});
