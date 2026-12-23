import { createClient } from '@supabase/supabase-js';
import { requireAdmin } from '../src/lib/admin-auth.js';
import { deleteCredential, getCredential, setCredential } from '../src/lib/credentials.js';
import { EMAIL_CREDENTIALS, formatSender, readSender, sendEmail } from '../supabase/functions/_shared/email.js';

// Ajustes › E-mail. Só guarda a chave e o remetente depois que um e-mail de teste
// sai para quem está configurando. A chave nunca volta para a tela.

type ApiRequest = { method?: string; body?: unknown; headers?: Record<string, string | string[] | undefined> };
type ApiResponse = { status: (code: number) => ApiResponse; json: (body: unknown) => void; end: () => void };

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const auth = await requireAdmin(req.headers?.authorization);
    if (!auth.ok) return res.status(auth.status).json({ ok: false, message: auth.message });
    const saved = readSender(await getCredential(auth.orgId, 'resend_api_key'), await getCredential(auth.orgId, 'email_remetente'));

    if (req.method === 'GET') {
      return res.status(200).json({ ok: true, ligado: Boolean(saved), nome: saved?.name ?? '', email: saved?.address ?? '' });
    }
    if (req.method === 'DELETE') {
      for (const key of EMAIL_CREDENTIALS) await deleteCredential(auth.orgId, key);
      return res.status(200).json({ ok: true });
    }
    if (req.method !== 'POST') return res.status(405).end();

    const body = (req.body ?? {}) as { chave?: unknown; nome?: unknown; email?: unknown };
    const key = String(body.chave ?? '').trim() || saved?.key || '';
    // Sinais que quebrariam o formato "Nome <e-mail>" do remetente.
    const name = String(body.nome ?? '').replace(/["<>,;:@()[\]\\\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    const address = String(body.email ?? '').trim().toLowerCase();
    if (!/^re_[A-Za-z0-9_]{10,}$/.test(key)) return res.status(400).json({ ok: false, message: 'A chave do Resend começa com re_. Copie de novo, inteira.' });
    if (!name) return res.status(400).json({ ok: false, message: 'Escreva o nome que aparece como remetente.' });
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address)) return res.status(400).json({ ok: false, message: 'Confira o e-mail do remetente.' });

    const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
    const { data } = await supabase.auth.admin.getUserById(auth.userId);
    const to = data.user?.email;
    if (!to) return res.status(400).json({ ok: false, message: 'A sua conta está sem e-mail.' });

    const sent = await sendEmail({ key, name, address }, to, {
      subject: 'O envio de e-mails está funcionando',
      title: 'O envio de e-mails está funcionando',
      text: 'Os convites da equipe e a recuperação de senha passam a sair por este remetente.',
    });
    if (!sent.ok) return res.status(400).json({ ok: false, message: sent.reason });
    await setCredential(auth.orgId, 'resend_api_key', key);
    await setCredential(auth.orgId, 'email_remetente', formatSender(name, address));
    return res.status(200).json({ ok: true, enviado_para: to });
  } catch (err) {
    console.error(JSON.stringify({ event: 'email_settings_error', message: err instanceof Error ? err.message : String(err) }));
    return res.status(500).json({ ok: false, message: 'Erro interno. Tente de novo em instantes.' });
  }
}
