// ============================================================================
// invite-team-member
// ----------------------------------------------------------------------------
// Admin manda e-mail + role. Dois caminhos, na mesma chamada:
//   1. gera o link do convite (generateLink type=invite) e devolve para o admin
//      copiar e mandar por WhatsApp;
//   2. se o Resend estiver ligado em Ajustes › E-mail, manda o MESMO link por
//      e-mail. Falha no e-mail não derruba o convite: o link continua valendo.
//
// Quem autoriza o convite é o banco, não o metadata: antes de criar o usuário
// a função registra o convite com `register_pending_invite` (service role) e
// recebe um token de uso único, que viaja em `invite_token`. O trigger
// `handle_new_user` só provisiona o app_user se achar esse registro para o
// mesmo e-mail, e tira papel e organização do registro. `invited_role` e
// `invited_org_id` seguem no metadata só para instalação que ainda não aplicou
// a migration 20260918120000: nela o trigger antigo continua lendo esses campos.
//
// mode: 'link' regenera o link de um convite pendente. O anterior deixa de valer,
// então o novo também sai por e-mail.
//
// Portão de segurança: generateLink(type=invite) num e-mail JÁ cadastrado
// devolve um link que dá sessão naquela conta. Sem checar antes, um admin
// poderia gerar link para o e-mail de outra organização ou do super admin e
// assumir a conta. A RPC invite_target_state decide quem pode receber link.
//
// Only `admin` callers may invite. Email is normalized to lowercase.
// ============================================================================

import { requireAdmin, AuthError } from '../_shared/auth.ts';
import { getAdminClient, getAuthAdminClient } from '../_shared/supabase-admin.ts';
import { getCredential } from '../_shared/credentials.ts';
import { inviteEmail, readSender, sendEmail } from '../_shared/email.ts';
import { jsonResponse, preflight } from '../_shared/cors.ts';

type Role = 'admin' | 'operator';

const ROLES = new Set<Role>(['admin', 'operator']);

// Traduz mensagens do gotrue (em inglês) para manter a UI em pt-BR.
function friendlyAuthError(raw: string): string {
  if (/invalid email|invalid format|Email address.*invalid/i.test(raw)) {
    return 'E-mail inválido ou domínio não suportado pelo provedor de auth.';
  }
  if (/already.*registered|User already registered/i.test(raw)) {
    return 'Já existe um usuário com esse e-mail.';
  }
  if (/rate limit/i.test(raw)) {
    return 'Muitos convites em sequência. Aguarde alguns minutos e tente de novo.';
  }
  if (/error sending|smtp|mail/i.test(raw)) {
    return 'O projeto não conseguiu enviar o e-mail. Use o link.';
  }
  if (/database error saving new user/i.test(raw)) {
    // O trigger handle_new_user recusou o usuário. Logo depois de atualizar o
    // banco, a API pode levar alguns segundos para enxergar a função nova.
    return 'O banco recusou a criação do convite. Aguarde um minuto e tente de novo.';
  }
  return raw;
}

// Banco que ainda não recebeu a migration 20260918120000 não tem a função
// register_pending_invite: o PostgREST responde PGRST202 (ou 42883).
function isMissingFunction(error: { code?: string; message?: string }): boolean {
  return (
    error.code === 'PGRST202' ||
    error.code === '42883' ||
    /could not find the function|function .* does not exist/i.test(error.message ?? '')
  );
}

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;

  try {
    const caller = await requireAdmin(req);

    let body: { email?: string; role?: Role; app_url?: string; mode?: 'invite' | 'link' };
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ ok: false, error: 'JSON inválido.' }, { status: 400 });
    }

    const email = (body.email ?? '').trim().toLowerCase();
    const role = body.role as Role | undefined;
    const mode = body.mode === 'link' ? 'link' : 'invite';

    // Regex mais estrita: bloqueia HTML/JS na parte local e exige TLD com 2+ chars.
    if (!email || email.length > 254 || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) {
      return jsonResponse({ ok: false, error: 'E-mail inválido.' }, { status: 400 });
    }
    if (mode === 'invite' && (!role || !ROLES.has(role))) {
      return jsonResponse({ ok: false, error: 'role inválido.' }, { status: 400 });
    }

    const admin = getAuthAdminClient();
    const db = getAdminClient();

    // Portão: o que existe neste e-mail, na visão da org de quem convida.
    const { data: state, error: stateError } = await db.rpc('invite_target_state', {
      p_email: email,
      p_org_id: caller.orgId,
    });
    if (stateError) {
      return jsonResponse(
        { ok: false, error: `Falha ao verificar o e-mail: ${stateError.message}` },
        { status: 500 },
      );
    }
    if (state === 'member') {
      return jsonResponse({ ok: false, error: 'Essa pessoa já faz parte da equipe.' }, { status: 409 });
    }
    if (state !== 'none' && state !== 'pending') {
      // other_org / super_admin / orphan: não revelamos qual, só barramos.
      return jsonResponse(
        { ok: false, error: 'Não é possível convidar este e-mail.' },
        { status: 409 },
      );
    }
    if (mode === 'link' && state !== 'pending') {
      return jsonResponse(
        { ok: false, error: 'Não há convite pendente para este e-mail.' },
        { status: 404 },
      );
    }

    // redirectTo aponta o link do convite para a tela /invite, onde a pessoa
    // define a senha. Prioridade:
    //   1. credencial `app_url` (URL de produção registrada no setup);
    //   2. `app_url` enviado pelo frontend (window.location.origin), garante
    //      que o link vá para o domínio real onde o app está rodando (Cloudflare),
    //      nunca localhost, mesmo sem a credencial configurada;
    //   3. sem nada válido: cai no Site URL do projeto Supabase.
    const isValidAppUrl = (u: string) => /^https:\/\/[^\s/]+\.[^\s/]+/.test(u);
    const credUrl = (await getCredential(caller.orgId, 'app_url'))?.replace(/\/$/, '') || '';
    const bodyUrl = (body.app_url ?? '').trim().replace(/\/$/, '');
    const appUrl = credUrl || (isValidAppUrl(bodyUrl) ? bodyUrl : '');
    const redirectTo = appUrl ? `${appUrl}/invite` : undefined;

    // Convite novo: registra no banco ANTES de criar o usuário. O token volta
    // em claro uma única vez e o banco guarda só o hash; o trigger
    // handle_new_user confere e-mail + token e marca o registro como usado.
    // Recopiar link (state 'pending') não cria usuário, então não registra nada.
    let inviteToken: string | null = null;
    if (mode === 'invite' && state === 'none') {
      const { data: token, error: registerError } = await db.rpc('register_pending_invite', {
        p_email: email,
        p_org_id: caller.orgId,
        p_role: role,
        p_invited_by: caller.userId,
      });
      if (registerError && !isMissingFunction(registerError)) {
        return jsonResponse(
          { ok: false, error: `Falha ao registrar o convite: ${registerError.message}` },
          { status: 500 },
        );
      }
      if (registerError) {
        // Banco sem a migration 20260918120000: o trigger antigo ainda decide
        // pelo metadata. O convite segue como antes, e o aviso fica no log.
        console.warn(JSON.stringify({ event: 'invite_registry_missing', hint: 'aplicar migration 20260918120000' }));
      } else {
        inviteToken = typeof token === 'string' && token ? token : null;
      }
    }

    const inviteMeta = {
      invited_role: role,
      invited_org_id: caller.orgId,
      invited_by: caller.email,
      ...(inviteToken ? { invite_token: inviteToken } : {}),
    };

    // Um token só por convite. Antes saía um e-mail e, logo depois, o link de
    // copiar: o segundo invalidava o primeiro e o e-mail chegava sempre expirado.
    // Agora o e-mail leva o mesmo link que aparece na tela.
    // Cria o usuário do convite, ou só gera um link novo quando ele já existe.
    const { data: link, error: linkError } = await admin.auth.admin.generateLink({
      type: 'invite',
      email,
      options: {
        ...(mode === 'invite' ? { data: inviteMeta } : {}),
        ...(redirectTo ? { redirectTo } : {}),
      },
    });

    if (linkError) {
      return jsonResponse(
        { ok: false, error: friendlyAuthError(linkError.message ?? '') },
        { status: linkError.status ?? 400 },
      );
    }

    // O link direto do Supabase gasta o convite em qualquer acesso, e a prévia do
    // WhatsApp acessa antes da pessoa. Este abre a nossa tela, que só usa o
    // convite no clique. Depois do # nada vai para servidor nem para log.
    const ourLink = appUrl && link?.properties?.hashed_token
      ? `${appUrl}/invite#convite=${link.properties.hashed_token}`
      : null;
    const sender = readSender(
      await getCredential(caller.orgId, 'resend_api_key'),
      await getCredential(caller.orgId, 'email_remetente'),
    );
    const sent = sender && ourLink ? await sendEmail(sender, email, inviteEmail(sender.name, ourLink)) : null;

    return jsonResponse({
      ok: true,
      email,
      role: role ?? null,
      emailed: sent?.ok === true,
      email_error: sent && !sent.ok ? sent.reason : null,
      invite_link: ourLink ?? link?.properties?.action_link ?? null,
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return jsonResponse({ ok: false, error: err.message }, { status: err.status });
    }
    console.error('invite-team-member error', err);
    return jsonResponse(
      { ok: false, error: err instanceof Error ? err.message : 'Erro interno' },
      { status: 500 },
    );
  }
});
