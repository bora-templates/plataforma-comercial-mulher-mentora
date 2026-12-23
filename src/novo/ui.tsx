import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Instagram, MessageCircle, X } from 'lucide-react';

export const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export const iniciais = (n: string) =>
  n.replace(/^[@+\d\s-]+$/, '').split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join('').toUpperCase() || '?';
export const erroDe = (e: unknown) => (e instanceof Error ? e.message : 'Tente de novo em instantes.');

export const telefone = (p: string | null | undefined) => {
  const d = (p ?? '').replace(/\D/g, '');
  const m = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(d);
  return m ? `${m[1]} ${m[2]}-${m[3]}` : p ?? '';
};

export function ha(iso: string | null | undefined, agora = Date.now()): string {
  if (!iso) return '';
  const min = Math.max(0, Math.round((agora - +new Date(iso)) / 60000));
  if (min < 1) return 'agora';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 && h < 6 ? `${h} h ${min % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? '1 dia' : `${d} dias`;
}

export function quando(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const hoje = new Date();
  const dias = Math.round(
    (+new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate()) - +new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5,
  );
  if (dias === 0) return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  if (dias === 1) return 'Ontem';
  if (dias > 1 && dias < 7) {
    const s = d.toLocaleDateString('pt-BR', { weekday: 'long' }).split('-')[0];
    return s[0].toUpperCase() + s.slice(1);
  }
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', ...(d.getFullYear() === hoje.getFullYear() ? {} : { year: '2-digit' }) });
}

export const Tag = ({ c, children }: { c: string; children: ReactNode }) => <span className={`tag ${c}`}>{children}</span>;

// Etiqueta criada pela equipe: a cor escolhida vira a bolinha, e o texto mantém
// contraste nos dois temas.
export const Etiqueta = ({ nome, cor, tirar }: { nome: string; cor: string; tirar?: () => void }) => (
  <span className="tag cinza"><i className="dot" style={{ background: cor }} />{nome}
    {tirar ? <button onClick={tirar} aria-label={`Tirar ${nome}`}><X style={{ width: 13, height: 13 }} /></button> : null}
  </span>
);

// A cor do avatar sai do nome, para a mesma pessoa ter sempre a mesma.
const corDoNome = (n: string) => [...n].reduce((s, c) => s + c.charCodeAt(0), 0) % 5;

export function Foto({ nome, src, canal, grande }: { nome: string; src?: string | null; canal?: 'whatsapp' | 'instagram'; grande?: boolean }) {
  return (
    <span className={`av a${corDoNome(nome)} ${grande ? 'gr' : ''}`}>
      {src ? <img src={src} alt="" /> : <span>{iniciais(nome)}</span>}
      {canal ? (
        <i className={`ch ${canal === 'instagram' ? 'ig' : ''}`} role="img" aria-label={canal === 'instagram' ? 'Instagram' : 'WhatsApp'}>
          {canal === 'instagram' ? <Instagram /> : <MessageCircle />}
        </i>
      ) : null}
    </span>
  );
}

export function Topo({ titulo, texto, children }: { titulo: string; texto: ReactNode; children?: ReactNode }) {
  return (
    <div className="pt">
      <div><h1>{titulo}</h1><p>{texto}</p></div>
      {children ? <div className="ac">{children}</div> : null}
    </div>
  );
}

export function Abas<T extends string>({ abas, atual, onTroca }: { abas: [T, string][]; atual: T; onTroca: (k: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {abas.map(([k, n]) => (
        <button key={k} role="tab" aria-selected={k === atual} onClick={() => onTroca(k)}>{n}</button>
      ))}
    </div>
  );
}

export const Campo = ({ rotulo, dica, children }: { rotulo: string; dica?: string; children: ReactNode }) => (
  <label className="f">{rotulo}{children}{dica ? <small>{dica}</small> : null}</label>
);

// Janela central ou gaveta lateral. Usa <dialog>: foco preso, Esc fecha e o
// foco volta para onde estava.
export function Janela({ titulo, onFecha, children, pe, grande, gaveta }: {
  titulo: string; onFecha: () => void; children: ReactNode; pe?: ReactNode; grande?: boolean; gaveta?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  const raiz = document.querySelector('.nv');
  const corpo = (
    <dialog
      ref={ref}
      className={`${gaveta ? 'drw' : ''} ${grande ? 'big' : ''}`}
      aria-label={titulo}
      onCancel={(e) => { if (e.target === ref.current) { e.preventDefault(); onFecha(); } }}
      onMouseDown={(e) => { if (e.target === ref.current) onFecha(); }}
    >
      <div className="dh">
        <h2>{titulo}</h2>
        <button className="btn q i" onClick={onFecha} aria-label="Fechar"><X /></button>
      </div>
      <div className="db">{children}</div>
      {pe ? <div className="df">{pe}</div> : null}
    </dialog>
  );
  return raiz ? createPortal(corpo, raiz) : corpo;
}

// Menu que abre no clique. Fecha ao escolher, ao clicar fora e no Esc.
export function Menu({ rotulo, botao, className = 'btn i', children, esquerda, largo }: {
  rotulo: string; botao: ReactNode; className?: string; children: ReactNode; esquerda?: boolean; largo?: boolean;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const fora = (e: MouseEvent) => {
      const d = ref.current;
      if (d?.open && !d.contains(e.target as Node)) d.open = false;
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && ref.current?.open) {
        ref.current.open = false;
        ref.current.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('mousedown', fora);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', fora);
      document.removeEventListener('keydown', esc);
    };
  }, []);
  return (
    <details className="mn" ref={ref}>
      <summary className={className} aria-label={rotulo} title={rotulo}>{botao}</summary>
      <div
        className={`pop ${esquerda ? 'l' : ''} ${largo ? 'pad' : ''}`}
        onClick={(e) => { if (!largo && (e.target as HTMLElement).closest('button') && ref.current) ref.current.open = false; }}
      >
        {children}
      </div>
    </details>
  );
}

export const Vazio = ({ children }: { children: ReactNode }) => <div className="emp">{children}</div>;
export const Carregando = () => <div className="emp" role="status">Carregando</div>;
export function Falha({ texto, onTenta }: { texto: string; onTenta: () => void }) {
  return (
    <div className="alert bad" role="alert">
      <span>Não deu para carregar. {texto}</span>
      <button className="btn" onClick={onTenta}>Tentar de novo</button>
    </div>
  );
}
