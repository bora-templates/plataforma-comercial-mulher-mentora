import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { getSupabase, getSupabaseCredentials } from '@/lib/supabase';

async function chamar(channelId: string, init: RequestInit = {}) {
  const { data } = await getSupabase().auth.getSession();
  const creds = getSupabaseCredentials();
  const res = await fetch(`${creds?.url ?? ''}/functions/v1/whatsapp-profile${init.method ? '' : `?channelId=${encodeURIComponent(channelId)}`}`, {
    ...init,
    headers: { Authorization: `Bearer ${data.session?.access_token ?? ''}`, apikey: creds?.anonKey ?? '', ...(init.headers ?? {}) },
  });
  return { ok: res.ok, body: await res.json().catch(() => ({})) };
}

function urlDaFoto(perfil: unknown): string | null {
  const p = perfil as Record<string, unknown> | null;
  const alvo = (p?.businessProfile ?? p?.data ?? p?.profile ?? p) as Record<string, unknown> | undefined;
  const url = alvo?.profilePictureUrl ?? alvo?.profile_picture_url;
  return typeof url === 'string' && url ? url : null;
}

/** Foto de perfil do número oficial (Zernio). Só admin vê a tela de Canais. */
export function FotoDoNumero({ channelId, nome }: { channelId: string; nome: string }) {
  const [foto, setFoto] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const carregar = async () => {
    const r = await chamar(channelId);
    if (r.ok) setFoto(urlDaFoto(r.body.profile));
  };
  useEffect(() => { void carregar(); }, [channelId]);

  const enviar = async (arquivo: File) => {
    if (!['image/jpeg', 'image/png'].includes(arquivo.type)) { toast.error('A foto precisa ser JPG ou PNG.'); return; }
    if (arquivo.size > 4 * 1024 * 1024) { toast.error('A foto precisa ter até 4 MB.'); return; }
    setEnviando(true);
    const form = new FormData();
    form.append('file', arquivo);
    form.append('channelId', channelId);
    const r = await chamar(channelId, { method: 'POST', body: form });
    setEnviando(false);
    if (!r.ok) { toast.error(r.body.error ?? 'Não deu para trocar a foto.'); return; }
    toast.success('Foto trocada. Pode levar alguns minutos para aparecer no WhatsApp.');
    setFoto(URL.createObjectURL(arquivo));
    setTimeout(() => void carregar(), 8000);
  };

  return (
    <section className="glass-card flex flex-wrap items-center gap-4 p-5">
      <div className="h-16 w-16 shrink-0 overflow-hidden rounded-full border border-[rgba(148,163,184,0.25)] bg-white/[0.04]">
        {foto ? <img src={foto} alt="Foto atual do número" className="h-full w-full object-cover" /> : null}
      </div>
      <div className="min-w-[12rem] flex-1">
        <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">Foto do número {nome}</h3>
        <p className="text-sm text-[var(--color-text-secondary)]">
          É a foto que o cliente vê no WhatsApp. Use JPG ou PNG quadrado, com até 4 MB.
        </p>
      </div>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png"
        className="hidden"
        aria-label="Escolher foto do número"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) void enviar(f); e.target.value = ''; }}
      />
      <button
        type="button"
        disabled={enviando}
        onClick={() => input.current?.click()}
        className="rounded-lg bg-[#FFB000] px-4 py-2 text-sm font-semibold text-[#171313] transition hover:opacity-90 disabled:opacity-50"
      >
        {enviando ? 'Enviando' : 'Trocar foto'}
      </button>
    </section>
  );
}
