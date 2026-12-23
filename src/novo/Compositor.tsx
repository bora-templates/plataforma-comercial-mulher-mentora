import { useEffect, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { BookOpen, Loader2, Mic, Paperclip, X, Zap } from 'lucide-react';
import { functionErrorMessage, getSupabase } from '@/lib/supabase';
import { useProducts } from '@/hooks/useProducts';
import type { SendResult } from '@/hooks/useMessages';
import type { Product } from '@/types/crm';
import { checkoutUrl, currentPrice, promoIsActive } from '../../supabase/functions/_shared/sales-catalog';
import type { Item } from './conversas-dados';
import { brl, Campo, erroDe, Janela, Vazio } from './ui';

const MAX = 25 * 1024 * 1024;

export interface Pronta { id: string; shortcut: string; content: string }

// O rascunho sobrevive à troca de conversa e de tela.
const rascunhos = new Map<string, string>();

export function precoDeHoje(p: Product): { valor: number | null; cheio: number | null; ate: string | null } {
  // A mesma conta que a IA usa para informar preço.
  const agora = new Date();
  const vale = promoIsActive(p, agora);
  return { valor: currentPrice(p, agora), cheio: vale ? p.price_full : null, ate: vale ? p.promo_ends_at : null };
}

export function Compositor({ item, enviar, onModelo }: {
  item: Item; enviar: (t: string, nota: boolean) => Promise<SendResult>; onModelo: () => void;
}) {
  const { c } = item;
  const [texto, setTexto] = useState(() => rascunhos.get(c.id) ?? '');
  const [nota, setNota] = useState(false);
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [subindo, setSubindo] = useState(false);
  const [segundos, setSegundos] = useState<number | null>(null);
  const [janela, setJanela] = useState<null | 'produtos' | 'prontas'>(null);
  const [prontas, setProntas] = useState<Pronta[]>([]);
  const campo = useRef<HTMLTextAreaElement>(null);
  const escolher = useRef<HTMLInputElement>(null);
  const gravador = useRef<MediaRecorder | null>(null);
  const descartar = useRef(false);
  const relogio = useRef<number>();
  const insta = c.channel === 'instagram';

  const lerProntas = async () => {
    const { data } = await getSupabase().from('quick_replies').select('id, shortcut, content').order('shortcut');
    setProntas((data ?? []) as Pronta[]);
  };
  useEffect(() => { void lerProntas(); }, []);
  useEffect(() => { if (texto) rascunhos.set(c.id, texto); else rascunhos.delete(c.id); }, [texto, c.id]);
  useEffect(() => {
    const t = campo.current;
    if (!t) return;
    t.style.height = 'auto';
    t.style.height = `${Math.min(t.scrollHeight + 2, Math.max(150, window.innerHeight * 0.35))}px`;
  }, [texto, nota, segundos]);
  useEffect(() => () => {
    window.clearInterval(relogio.current);
    descartar.current = true;
    gravador.current?.stream.getTracks().forEach((t) => t.stop());
  }, []);

  const subir = async (f: File, extra: Record<string, string>) => {
    setSubindo(true);
    try {
      const form = new FormData();
      form.append('conversation_id', c.id);
      form.append('file', f);
      for (const [k, v] of Object.entries(extra)) form.append(k, v);
      const { data, error } = await getSupabase().functions.invoke('send-operator-media', { body: form });
      if (error || !data?.ok) {
        toast.error('O arquivo não foi enviado', { description: await functionErrorMessage(error, data) });
        return false;
      }
      return true;
    } catch (e) {
      toast.error('O arquivo não foi enviado', { description: erroDe(e) });
      return false;
    } finally {
      setSubindo(false);
    }
  };

  const gravar = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : undefined;
      const r = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const partes: Blob[] = [];
      descartar.current = false;
      r.ondataavailable = (e) => { if (e.data.size) partes.push(e.data); };
      r.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        window.clearInterval(relogio.current);
        setSegundos(null);
        if (!descartar.current && partes.length) {
          const tipo = r.mimeType || 'audio/webm';
          void subir(new File(partes, 'voice-note.webm', { type: tipo }), { voice_note: 'true' });
        }
      };
      gravador.current = r;
      r.start();
      setSegundos(0);
      relogio.current = window.setInterval(() => setSegundos((s) => (s ?? 0) + 1), 1000);
    } catch {
      toast.error('Não deu para usar o microfone', { description: 'Libere o microfone para este site no navegador.' });
    }
  };

  const mandar = async (e?: FormEvent) => {
    e?.preventDefault();
    const t = texto.trim();
    if (subindo) return;
    if (arquivo) {
      if (await subir(arquivo, t ? { content: t } : {})) { setArquivo(null); setTexto(''); }
      return;
    }
    if (!t || (t.startsWith('/') && sugestoes.length)) return;
    setTexto('');
    const r = await enviar(t, nota);
    if (nota && r.ok) { setNota(false); toast.success('Nota salva. A pessoa não vê.'); }
    if (r.ok && r.zernioError) toast.warning('Ficou salva, mas não chegou para a pessoa', { description: r.zernioError });
  };

  const busca = texto.startsWith('/') ? texto.slice(1).toLowerCase() : null;
  const sugestoes = busca === null ? [] : prontas.filter((p) => p.shortcut.startsWith(busca));
  const usar = (t: string) => { setTexto(t); setNota(false); setTimeout(() => campo.current?.focus()); };

  if (item.fila === 'fechada') return <div className="cp"><div className="alert cinza"><span>Conversa fechada. Ela volta sozinha se a pessoa escrever.</span></div></div>;

  const travada = item.prazoAcabou && !nota;
  return (
    <div className={`cp ${nota ? 'nota' : ''}`}>
      {busca !== null ? (
        <div className="qr">
          {sugestoes.map((p) => <button type="button" key={p.id} onClick={() => usar(p.content)}><b>/{p.shortcut}</b> {p.content}</button>)}
          {!sugestoes.length ? <p className="hint">{prontas.length ? 'Nenhuma resposta com esse atalho.' : 'Você ainda não criou respostas prontas.'}</p> : null}
          <button type="button" onClick={() => { setTexto(''); setJanela('prontas'); }}>Criar e editar respostas prontas</button>
        </div>
      ) : null}
      <div className="tp">
        <div role="tablist" className="ac">
          <button type="button" role="tab" aria-selected={!nota} onClick={() => setNota(false)}>Mensagem</button>
          <button type="button" role="tab" aria-selected={nota} onClick={() => { setNota(true); setArquivo(null); }}>Nota da equipe</button>
        </div>
        {!nota && !travada && segundos === null ? (
          <div className="x">
            <button type="button" className="btn q i" onClick={() => usar('/')} title="Respostas prontas" aria-label="Respostas prontas"><Zap /></button>
            <button type="button" className="btn q i" onClick={() => setJanela('produtos')} title="Enviar produto" aria-label="Enviar produto"><BookOpen /></button>
            <button type="button" className="btn q i" onClick={() => escolher.current?.click()} title="Anexar arquivo" aria-label="Anexar arquivo"><Paperclip /></button>
            <button type="button" className="btn q i" onClick={() => void gravar()} disabled={subindo} title="Gravar áudio" aria-label="Gravar áudio"><Mic /></button>
          </div>
        ) : null}
      </div>
      <input
        ref={escolher} type="file" hidden accept="image/*,audio/*,video/*,application/pdf"
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          e.target.value = '';
          if (f && f.size > MAX) return void toast.error('O arquivo passa de 25 MB.');
          setArquivo(f);
        }}
      />
      {travada ? (
        <div className="alert espera">
          <span>{insta
            ? 'O prazo de resposta do Instagram acabou. Dá para responder quando a pessoa escrever de novo.'
            : 'Passaram 24 horas da última mensagem da pessoa. A Meta só deixa retomar com um modelo aprovado.'}</span>
          {!insta ? <button type="button" className="btn" onClick={onModelo}>Escolher modelo</button> : null}
        </div>
      ) : segundos !== null ? (
        <div className="alert bad">
          <span>Gravando, {Math.floor(segundos / 60)}:{String(segundos % 60).padStart(2, '0')}</span>
          <div className="ac">
            <button type="button" className="btn" onClick={() => { descartar.current = true; gravador.current?.stop(); }}>Descartar</button>
            <button type="button" className="btn p" onClick={() => gravador.current?.stop()}>Enviar áudio</button>
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void mandar(e)}>
          <div className="cx">
            {arquivo ? <span className="tag cinza"><Paperclip />{arquivo.name}<button type="button" onClick={() => setArquivo(null)} aria-label="Tirar arquivo"><X /></button></span> : null}
            <textarea
              id="nv-msg" ref={campo} className="in s" rows={1} value={texto} onChange={(e) => setTexto(e.target.value)}
              aria-label={nota ? 'Nota da equipe' : 'Mensagem'}
              placeholder={arquivo ? 'Legenda, se quiser' : nota ? 'Só a equipe vê esta nota' : 'Escreva, ou / para respostas prontas'}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
                e.preventDefault();
                if (busca && sugestoes.length) usar(sugestoes[0].content);
                else void mandar();
              }}
            />
          </div>
          <button className="btn p" disabled={subindo || (!texto.trim() && !arquivo)}>{subindo ? <Loader2 className="gira" /> : null}{nota ? 'Salvar' : 'Enviar'}</button>
        </form>
      )}
      {janela === 'produtos' ? <Produtos onFecha={() => setJanela(null)} onUsa={(t) => { setJanela(null); usar(t); }} /> : null}
      {janela === 'prontas' ? <Prontas lista={prontas} onMuda={lerProntas} onFecha={() => setJanela(null)} /> : null}
    </div>
  );
}

function Produtos({ onFecha, onUsa }: { onFecha: () => void; onUsa: (t: string) => void }) {
  const { products, loading } = useProducts();
  const [q, setQ] = useState('');
  const venda = products.filter((p) => p.is_active && p.checkout_url && p.name.toLowerCase().includes(q.trim().toLowerCase()));
  // O link sai com o cupom que estiver valendo. No boleto ou Pix parcelado o total
  // é maior, então o preço à vista não entra no texto.
  const texto = (p: Product, parcelado: boolean) => {
    const url = checkoutUrl(parcelado ? p.checkout_url_alt : p.checkout_url, p, new Date());
    const { valor } = precoDeHoje(p);
    return parcelado
      ? `${p.name} no boleto ou Pix parcelado. O total fica maior que à vista, e o valor certinho aparece na página antes de confirmar.\n${url}`
      : `${p.name}${valor ? ` por ${brl(valor)} à vista` : ''}. O link para pagar é este:\n${url}`;
  };
  return (
    <Janela titulo="Enviar produto" onFecha={onFecha}>
      <p className="hint">O preço e o link vêm do cadastro. O texto vai para a caixa de mensagem, e você confere antes de enviar.</p>
      <input className="in" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar produto" aria-label="Buscar produto" />
      <div>
        {venda.map((p) => {
          const { valor, cheio, ate } = precoDeHoje(p);
          return (
            <div className="li" key={p.id}>
              <div><b>{p.name}</b><small>{valor == null ? 'Sem preço no cadastro' : cheio ? `De ${brl(cheio)} por ${brl(valor)}${ate ? `, até ${new Date(ate).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}` : ''}` : brl(valor)}</small></div>
              <div className="ac">
                <button className="btn" onClick={() => onUsa(texto(p, false))}>Cartão ou Pix</button>
                {p.checkout_url_alt ? <button className="btn" onClick={() => onUsa(texto(p, true))}>Boleto parcelado</button> : null}
              </div>
            </div>
          );
        })}
        {!venda.length ? <Vazio>{loading ? 'Carregando' : 'Nenhum produto à venda com esse nome.'}</Vazio> : null}
      </div>
    </Janela>
  );
}

function Prontas({ lista, onMuda, onFecha }: { lista: Pronta[]; onMuda: () => Promise<void>; onFecha: () => void }) {
  const [edita, setEdita] = useState<{ id?: string; shortcut: string; content: string } | null>(null);
  const t = () => getSupabase().from('quick_replies');
  const salvar = async () => {
    if (!edita) return;
    const v = { shortcut: edita.shortcut.trim().replace(/^\//, '').toLowerCase(), content: edita.content.trim() };
    if (!/^[a-z0-9_-]{1,30}$/.test(v.shortcut)) return void toast.error('Use só letras sem acento, números e hífen no atalho.');
    const { error } = edita.id ? await t().update(v).eq('id', edita.id) : await t().insert(v);
    if (error) return void toast.error('Não deu para salvar', { description: error.code === '23505' ? 'Já existe uma resposta com esse atalho.' : error.message });
    await onMuda();
    setEdita(null);
  };
  return (
    <Janela
      titulo={edita ? (edita.id ? 'Editar resposta' : 'Nova resposta') : 'Respostas prontas'} onFecha={onFecha}
      pe={edita
        ? <><button className="btn" onClick={() => setEdita(null)}>Voltar</button><button className="btn p" disabled={!edita.shortcut.trim() || !edita.content.trim()} onClick={() => void salvar()}>Salvar</button></>
        : <button className="btn p" onClick={() => setEdita({ shortcut: '', content: '' })}>Nova resposta</button>}
    >
      {edita ? (
        <>
          <Campo rotulo="Atalho" dica="Digite / e o atalho na caixa de mensagem."><input className="in" autoFocus value={edita.shortcut} onChange={(e) => setEdita({ ...edita, shortcut: e.target.value })} placeholder="acesso" /></Campo>
          <Campo rotulo="Texto"><textarea className="in" rows={5} value={edita.content} onChange={(e) => setEdita({ ...edita, content: e.target.value })} /></Campo>
        </>
      ) : lista.length ? (
        <div>{lista.map((p) => (
          <div className="li" key={p.id}>
            <div><b>/{p.shortcut}</b><small>{p.content}</small></div>
            <div className="ac">
              <button className="btn" onClick={() => setEdita(p)}>Editar</button>
              <button className="btn r" onClick={async () => { if (window.confirm(`Apagar a resposta /${p.shortcut}?`)) { await t().delete().eq('id', p.id); await onMuda(); } }}>Apagar</button>
            </div>
          </div>
        ))}</div>
      ) : <Vazio>Crie textos que a equipe usa todo dia, como o aviso de acesso ou o link do suporte.</Vazio>}
    </Janela>
  );
}
