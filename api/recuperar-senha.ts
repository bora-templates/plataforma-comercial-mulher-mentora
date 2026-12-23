import { createClient } from '@supabase/supabase-js';
import { getCredential } from '../src/lib/credentials.js';
import { readSender, recoveryEmail, sendEmail } from '../supabase/functions/_shared/email.js';

// "Esqueci minha senha". Rota pública: responde sempre a mesma coisa, exista ou não
// a conta. O link usa o endereço em que o próprio Worker atendeu, e nunca um que
// venha no pedido: senão alguém pediria a senha de outra pessoa com o link
// apontando para um site falso.

type ApiRequest = { method?: string; body?: unknown; origin?: string };
type ApiResponse = { status: (code: number) => ApiResponse; json: (body: unknown) => void; end: () => void };

const RESPOSTA_MINIMA_MS = 1500; // esconde a diferença de tempo entre ter e não ter conta

async function enviar(email: string, origin: string): Promise<void> {
  const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: org, error } = await supabase.schema('whatsapp_hub').rpc('start_password_recovery', { p_email: email });
  if (error) throw new Error(error.message);
  if (!org) return;

  const sender = readSender(await getCredential(org as string, 'resend_api_key'), await getCredential(org as string, 'email_remetente'));
  if (sender) {
    const { data, error: linkError } = await supabase.auth.admin.generateLink({ type: 'recovery', email });
    if (linkError) throw new Error(linkError.message);
    // O link abre a nossa tela, que só gasta o código no clique. Programa de e-mail
    // que visita os links antes da pessoa não invalida nada.
    const sent = await sendEmail(sender, email, recoveryEmail(`${origin}/invite#recuperar=${data.properties.hashed_token}`));
    if (sent.ok) return;
    console.error(JSON.stringify({ event: 'recovery_email_failed', reason: sent.reason }));
  }
  // Sem Resend, ou se ele falhou: o e-mail padrão do Supabase.
  const { error: resetError } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${origin}/invite` });
  if (resetError) throw new Error(resetError.message);
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') return res.status(405).end();
  const email = String((req.body as { email?: unknown } | null)?.email ?? '').trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) || !req.origin) {
    return res.status(400).json({ ok: false, message: 'Confira o e-mail.' });
  }
  await Promise.all([
    new Promise((r) => setTimeout(r, RESPOSTA_MINIMA_MS)),
    enviar(email, req.origin).catch((err) =>
      console.error(JSON.stringify({ event: 'password_recovery_error', message: err instanceof Error ? err.message : String(err) }))),
  ]);
  return res.status(200).json({ ok: true });
}
