// E-mails da plataforma (convite, recuperação de senha e teste), pelo Resend.
// Código puro, sem Deno: as Edge Functions e as rotas de api/ usam o mesmo arquivo.

export interface EmailSender { key: string; name: string; address: string }

// A chave e o remetente ficam no cofre da organização.
export const EMAIL_CREDENTIALS = ['resend_api_key', 'email_remetente'] as const;

export const formatSender = (name: string, address: string): string => `${name} <${address}>`;

export function readSender(key: string | null | undefined, sender: string | null | undefined): EmailSender | null {
  const m = /^(.+) <([^<>\s]+@[^<>\s]+)>$/.exec(sender?.trim() ?? '');
  return key?.trim() && m ? { key: key.trim(), name: m[1], address: m[2] } : null;
}

const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export interface EmailContent { subject: string; title: string; text: string; button?: { label: string; url: string }; footer?: string }

export const inviteEmail = (company: string, url: string): EmailContent => ({
  subject: `Seu acesso à plataforma: ${company}`,
  title: 'Você foi convidado',
  text: `${company} convidou você para a equipe na plataforma. Aceite o convite para pôr o seu nome e criar a senha.`,
  button: { label: 'Aceitar convite', url },
  footer: 'O convite vale por 1 hora e só pode ser usado uma vez. Se passar do prazo, peça outro a quem convidou você.',
});

export const recoveryEmail = (url: string): EmailContent => ({
  subject: 'Crie uma senha nova',
  title: 'Crie uma senha nova',
  text: 'Recebemos um pedido para trocar a senha da sua conta na plataforma.',
  button: { label: 'Criar senha nova', url },
  footer: 'O link vale por 1 hora e só pode ser usado uma vez. Se você não pediu, ignore este e-mail: a sua senha continua a mesma.',
});

export function renderEmail(sender: string, c: EmailContent): { html: string; text: string } {
  const e = escapeHtml;
  const button = c.button
    ? `<p style="margin:24px 0"><a href="${e(c.button.url)}" style="display:inline-block;background:#1f2a5c;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 22px;border-radius:8px">${e(c.button.label)}</a></p>
<p style="margin:0 0 16px;font-size:13px;color:#5b5b64">Se o botão não abrir, copie este endereço no navegador:<br><span style="word-break:break-all">${e(c.button.url)}</span></p>`
    : '';
  return {
    html: `<!doctype html><html lang="pt-BR"><body style="margin:0;background:#f4f4f5;padding:24px 12px;font-family:Inter,Arial,sans-serif;color:#18181b">
<div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e4e4e7;border-radius:12px;padding:28px">
<p style="margin:0 0 16px;font-size:13px;color:#5b5b64">${e(sender)}</p>
<h1 style="margin:0 0 8px;font-size:20px;line-height:1.3">${e(c.title)}</h1>
<p style="margin:0;font-size:15px;line-height:1.5">${e(c.text)}</p>
${button}${c.footer ? `<p style="margin:16px 0 0;font-size:13px;line-height:1.5;color:#5b5b64">${e(c.footer)}</p>` : ''}
</div></body></html>`,
    text: [c.title, c.text, c.button ? `${c.button.label}: ${c.button.url}` : '', c.footer ?? ''].filter(Boolean).join('\n\n'),
  };
}

export async function sendEmail(sender: EmailSender, to: string, content: EmailContent): Promise<{ ok: true } | { ok: false; reason: string }> {
  let res: Response;
  try {
    res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sender.key}`,
        'Content-Type': 'application/json',
        'User-Agent': 'plataforma-comercial/2.0', // o Resend recusa pedido sem isto
      },
      body: JSON.stringify({ from: formatSender(sender.name, sender.address), to: [to], subject: content.subject, ...renderEmail(sender.name, content) }),
    });
  } catch {
    return { ok: false, reason: 'O Resend não respondeu. Tente de novo em um minuto.' };
  }
  if (res.ok) return { ok: true };
  const raw = await res.text();
  if (/quota/i.test(raw)) return { ok: false, reason: 'O limite de e-mails da conta do Resend acabou.' };
  if (res.status === 429) return { ok: false, reason: 'Muitos e-mails ao mesmo tempo. Tente de novo em um minuto.' };
  if (/own email address|testing emails/i.test(raw)) {
    return { ok: false, reason: 'Com o remetente de teste, o Resend só entrega para o dono da conta. Verifique o seu domínio no Resend e use um e-mail dele.' };
  }
  if (/not verified/i.test(raw)) return { ok: false, reason: `O domínio de ${sender.address} ainda não foi verificado no Resend.` };
  if (res.status === 401 || /api key/i.test(raw)) return { ok: false, reason: 'O Resend não aceitou a chave. Copie de novo, inteira.' };
  return { ok: false, reason: `O Resend recusou o envio (${res.status}). Confira o remetente.` };
}
