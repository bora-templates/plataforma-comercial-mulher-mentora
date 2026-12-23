import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link, Outlet, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { BarChart3, Bell, Bot, Building2, ChevronsUpDown, Columns3, Inbox, LogOut, Megaphone, MoreHorizontal, Search, Settings, Sun, Users, X, type LucideIcon } from 'lucide-react';
import { BRAND } from '@/config/brand';
import { SupportBanner } from '@/app/layout/SupportBanner';
import { useAppUser } from '@/app/providers/AppUserProvider';
import { useAuth } from '@/app/providers/AuthProvider';
import { useNotifications } from '@/hooks/useNotifications';
import { getSupabase } from '@/lib/supabase';
import { ConversasProvider, FILAS, IA_NOME, useConversasNovas } from './conversas-dados';
import { trocarTema, useTema, type Tema } from './modelo';
import { SaidaDeEmergencia } from './Escolha';
import { Antigo } from './PaginaAntiga';
import { Campo, erroDe, ha, Janela, Menu, Tag, telefone, Vazio } from './ui';

interface ItemMenu { para: string; nome: string; icone: LucideIcon; admin?: boolean; tambem?: string[]; area: string }

export const MENU: ItemMenu[] = [
  { para: '/hoje', area: 'hoje', nome: 'Hoje', icone: Sun, admin: true },
  { para: '/inbox', area: 'conversas', nome: 'Conversas', icone: Inbox },
  { para: '/funil', area: 'funil', nome: 'Funil', icone: Columns3, admin: true },
  { para: '/contacts', area: 'pessoas', nome: 'Pessoas', icone: Users },
  { para: '/ai-agent', area: 'ia', nome: IA_NOME, icone: Bot, admin: true },
  { para: '/campaigns', area: 'campanhas', nome: 'Campanhas', icone: Megaphone, admin: true, tambem: ['/automations'] },
  { para: '/dashboard', area: 'resultados', nome: 'Resultados', icone: BarChart3, admin: true },
  { para: '/settings/profile', area: 'ajustes', nome: 'Ajustes', icone: Settings },
];

type Aberta = null | 'busca' | 'avisos' | 'mais' | 'empresas' | 'fila';

export default function NovoLayout() {
  return (
    <ConversasProvider>
      <Casca />
    </ConversasProvider>
  );
}

function Casca() {
  const { pathname } = useLocation();
  const { role, orgName, isSuperAdmin, displayName } = useAppUser();
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const avisos = useNotifications();
  const { ia, conta } = useConversasNovas();
  const [aberta, setAberta] = useState<Aberta>(null);
  const main = useRef<HTMLElement>(null);

  const menu = MENU.filter((m) => !m.admin || role === 'admin');
  const ativo = (m: ItemMenu) => [m.para, ...(m.tambem ?? [])].some((p) => pathname === p || pathname.startsWith(`${p}/`));
  const nome = displayName?.trim() || user?.email?.split('@')[0] || 'Você';

  useEffect(() => { setAberta(null); }, [pathname]);

  useEffect(() => {
    const tecla = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setAberta('busca');
      }
    };
    window.addEventListener('keydown', tecla);
    return () => window.removeEventListener('keydown', tecla);
  }, []);

  const sair = async () => {
    await signOut();
    navigate('/auth/login', { replace: true });
  };

  const barra = menu.slice(0, 4);
  const vez = conta('vez');

  return (
    <div className="nv">
      <Antigo className="faixa"><SupportBanner /></Antigo>
      <div className="shell">
        <aside className="side" aria-label="Menu">
          {isSuperAdmin ? (
            <button className="org" onClick={() => setAberta('empresas')}>
              <img className="logo" src={BRAND.mark} alt="" />
              <span>{orgName ?? BRAND.owner}<small>Trocar de empresa</small></span>
              <ChevronsUpDown />
            </button>
          ) : (
            <div className="org"><img className="logo" src={BRAND.mark} alt="" /><span>{orgName ?? BRAND.owner}</span></div>
          )}
          <div className="quick">
            <button onClick={() => setAberta('busca')}><Search />Buscar<kbd>Ctrl K</kbd></button>
            <button className="bell" onClick={() => setAberta('avisos')} aria-label={`Avisos, ${avisos.unreadCount} novos`}>
              <Bell />{avisos.unreadCount ? <i>{avisos.unreadCount > 99 ? '99+' : avisos.unreadCount}</i> : null}
            </button>
          </div>
          <nav className="nav">
            {menu.map((m) => (
              <div key={m.para}>
                <Link to={m.para} data-area={m.area} className={ativo(m) ? 'on' : ''} aria-current={ativo(m) ? 'page' : undefined}>
                  <m.icone /><span className="f">{m.nome}</span>
                  {m.para === '/ai-agent' && ia?.test_mode ? <Tag c="vez">Em teste</Tag> : null}
                </Link>
                {m.para === '/inbox' ? <Filas onNova={() => setAberta('fila')} /> : null}
              </div>
            ))}
          </nav>
          <div className="foot">
            <Menu rotulo="Sua conta" className="eu" esquerda botao={<><span className="av pq"><span>{nome.slice(0, 2).toUpperCase()}</span></span><span className="f">{nome}</span><MoreHorizontal /></>}>
              <OpcoesDeTema />
              {isSuperAdmin ? <><hr /><Link to="/admin"><Building2 />Empresas</Link></> : null}
              <hr />
              <button onClick={() => void sair()}><LogOut />Sair da conta</button>
            </Menu>
          </div>
        </aside>
        <main ref={main} tabIndex={-1} data-area={MENU.find(ativo)?.area}>
          <SaidaDeEmergencia key={pathname}><Outlet /></SaidaDeEmergencia>
        </main>
      </div>
      <nav className="bar" aria-label="Menu do celular" style={{ '--n': barra.length + 1 } as CSSProperties}>
        {barra.map((m) => (
          <Link key={m.para} to={m.para} data-area={m.area} className={ativo(m) ? 'on' : ''}>
            <m.icone />{m.nome}
            {m.para === '/inbox' && vez ? <span className="n hot">{vez}</span> : null}
          </Link>
        ))}
        <button onClick={() => setAberta('mais')} className={menu.slice(4).some(ativo) ? 'on' : ''}><MoreHorizontal />Mais</button>
      </nav>

      {aberta === 'busca' ? <Busca onFecha={() => setAberta(null)} /> : null}
      {aberta === 'fila' ? <NovaFila onFecha={() => setAberta(null)} /> : null}
      {aberta === 'empresas' ? <Empresas onFecha={() => setAberta(null)} /> : null}
      {aberta === 'avisos' ? (
        <Janela
          titulo="Avisos" gaveta onFecha={() => setAberta(null)}
          pe={avisos.unreadCount ? <button className="btn" onClick={() => void avisos.markAllRead()}>Marcar todos como lidos</button> : undefined}
        >
          {avisos.notifications.map((n) => (
            <div className="li" key={n.id}>
              <div>{n.is_read ? n.title : <b>{n.title}</b>}<small>{n.body ? `${n.body.slice(0, 120)}, ` : ''}há {ha(n.created_at)}</small></div>
              {n.conversation_id ? (
                <button className="btn" onClick={() => { void avisos.markRead(n.id); setAberta(null); navigate(`/inbox?conversation=${n.conversation_id}`); }}>Abrir</button>
              ) : !n.is_read ? <button className="btn" onClick={() => void avisos.markRead(n.id)}>Ok</button> : null}
            </div>
          ))}
          {!avisos.notifications.length ? <Vazio>Nenhum aviso por enquanto. Aqui aparecem mensagem que precisa da equipe, venda e falha de envio.</Vazio> : null}
        </Janela>
      ) : null}
      {aberta === 'mais' ? (
        <Janela titulo="Mais" gaveta onFecha={() => setAberta(null)}>
          <div className="lista-mais">
            {menu.slice(4).map((m) => <Link key={m.para} to={m.para}><m.icone />{m.nome}</Link>)}
            <button onClick={() => setAberta('avisos')}><Bell />Avisos{avisos.unreadCount ? <Tag c="bad">{avisos.unreadCount}</Tag> : null}</button>
            <button onClick={() => setAberta('busca')}><Search />Buscar</button>
            {isSuperAdmin ? <button onClick={() => setAberta('empresas')}><Building2 />Trocar de empresa</button> : null}
            {isSuperAdmin ? <Link to="/admin"><Building2 />Empresas</Link> : null}
            <hr /><OpcoesDeTema /><hr />
            <button onClick={() => void sair()}><LogOut />Sair da conta</button>
          </div>
        </Janela>
      ) : null}
    </div>
  );
}

function OpcoesDeTema() {
  const tema = useTema();
  const op: [Tema, string][] = [['claro', 'Tema claro'], ['escuro', 'Tema escuro'], ['auto', 'Igual ao do aparelho']];
  return <>{op.map(([k, n]) => <button key={k} onClick={() => trocarTema(k)} aria-pressed={tema === k}>{tema === k ? <b>{n}</b> : n}</button>)}</>;
}

function Filas({ onNova }: { onNova: () => void }) {
  const { conta, salvas, apagar, tags } = useConversasNovas();
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const atual = pathname === '/inbox' ? params.get('fila') : null;
  return (
    <div className="tree">
      {Object.entries(FILAS).map(([k, n]) => {
        const q = conta(k);
        return (
          <Link key={k} to={`/inbox?fila=${k}`} className={`${k} ${atual === k ? 'on' : ''}`}>
            <i className="dot" /><span className="f">{n}</span><span className={`n ${k === 'vez' && q ? 'hot' : ''}`}>{q}</span>
          </Link>
        );
      })}
      <p>Filas salvas<button onClick={onNova}>Nova</button></p>
      {salvas.map((s) => (
        <span className="salva" key={s.id}>
          <Link to={`/inbox?fila=${s.id}`} className={atual === s.id ? 'on' : ''}>
            <i className="dot" style={{ background: tags.tags.find((t) => t.id === s.tagId)?.color }} />
            <span className="f">{s.nome}</span><span className="n">{conta(s.id)}</span>
          </Link>
          <button onClick={() => apagar(s.id)} aria-label={`Apagar a fila ${s.nome}`}><X /></button>
        </span>
      ))}
    </div>
  );
}

function NovaFila({ onFecha }: { onFecha: () => void }) {
  const { tags, salvar } = useConversasNovas();
  const navigate = useNavigate();
  const [nome, setNome] = useState('');
  const [tag, setTag] = useState('');
  const escolhida = tag || tags.tags[0]?.id || '';
  return (
    <Janela
      titulo="Salvar fila" onFecha={onFecha}
      pe={<><button className="btn" onClick={onFecha}>Cancelar</button>
        <button className="btn p" disabled={!escolhida} onClick={() => {
          const id = salvar({ nome: nome.trim() || tags.tags.find((t) => t.id === escolhida)!.name, tagId: escolhida });
          onFecha();
          navigate(`/inbox?fila=${id}`);
        }}>Salvar</button></>}
    >
      {tags.tags.length ? (
        <>
          <Campo rotulo="Mostrar quem tem a etiqueta" dica="A fila aparece no seu menu, neste navegador, e conta sozinha.">
            <select className="in" value={escolhida} onChange={(e) => setTag(e.target.value)}>
              {tags.tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Campo>
          <Campo rotulo="Nome da fila"><input className="in" value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Se ficar vazio, usa o nome da etiqueta" /></Campo>
        </>
      ) : <Vazio>Crie uma etiqueta em Pessoas para poder montar uma fila com ela.</Vazio>}
    </Janela>
  );
}

// Busca geral: pessoas no banco, texto das mensagens e telas.
function Busca({ onFecha }: { onFecha: () => void }) {
  const navigate = useNavigate();
  const { role } = useAppUser();
  const { itens } = useConversasNovas();
  const [q, setQ] = useState('');
  const [pessoas, setPessoas] = useState<{ id: string; name: string | null; phone: string | null; email: string | null }[]>([]);
  const [mensagens, setMensagens] = useState<{ conversation_id: string; content: string }[]>([]);
  const termo = q.trim();

  useEffect(() => {
    if (termo.length < 2) { setPessoas([]); setMensagens([]); return; }
    let vale = true;
    const t = setTimeout(async () => {
      const limpo = termo.replace(/[%,()"\\]/g, ' ').trim();
      const dig = termo.replace(/\D/g, '');
      const ou = [`name.ilike.%${limpo}%`, `email.ilike.%${limpo}%`, ...(dig.length >= 4 ? [`phone.ilike.%${dig}%`] : [])].join(',');
      const s = getSupabase();
      const [a, b] = await Promise.all([
        s.from('contacts').select('id, name, phone, email').or(ou).limit(8),
        s.from('messages').select('conversation_id, content').ilike('content', `%${limpo}%`).eq('is_private_note', false).order('created_at', { ascending: false }).limit(40),
      ]);
      if (!vale) return;
      setPessoas(a.data ?? []);
      const vistas = new Set<string>();
      setMensagens(((b.data ?? []) as { conversation_id: string; content: string }[]).filter((m) => !vistas.has(m.conversation_id) && vistas.add(m.conversation_id)).slice(0, 6));
    }, 250);
    return () => { vale = false; clearTimeout(t); };
  }, [termo]);

  const ir = (p: string) => { onFecha(); navigate(p); };
  const telas = MENU.filter((m) => (!m.admin || role === 'admin') && m.nome.toLowerCase().includes(termo.toLowerCase()));
  return (
    <Janela titulo="Buscar" onFecha={onFecha}>
      <input className="in" autoFocus value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar" placeholder="Nome, telefone, mensagem ou tela" />
      <div>
        {pessoas.map((p) => {
          const conv = itens.find((i) => i.c.contact_id === p.id && !i.bloqueada);
          return (
            <div className="li" key={p.id}>
              <div><b>{p.name || telefone(p.phone) || 'Sem nome'}</b><small>{[p.name ? telefone(p.phone) : '', p.email].filter(Boolean).join(', ')}</small></div>
              <div className="ac">
                {conv ? <button className="btn" onClick={() => ir(`/inbox?conversation=${conv.c.id}`)}>Conversa</button> : null}
                <button className="btn" onClick={() => ir(`/contacts/${p.id}`)}>Ficha</button>
              </div>
            </div>
          );
        })}
        {mensagens.map((m) => {
          const i = itens.find((x) => x.c.id === m.conversation_id);
          return i && !i.bloqueada ? (
            <div className="li" key={m.conversation_id}>
              <div><b>{i.nome}</b><small>Mensagem: {m.content.slice(0, 90)}</small></div>
              <button className="btn" onClick={() => ir(`/inbox?conversation=${m.conversation_id}`)}>Conversa</button>
            </div>
          ) : null;
        })}
        {telas.map((m) => (
          <div className="li" key={m.para}><div>{m.nome}<small>Tela</small></div><button className="btn" onClick={() => ir(m.para)}>Ir</button></div>
        ))}
        {termo.length >= 2 && !pessoas.length && !mensagens.length && !telas.length ? <Vazio>Nada encontrado com esse texto.</Vazio> : null}
      </div>
    </Janela>
  );
}

function Empresas({ onFecha }: { onFecha: () => void }) {
  const { session } = useAuth();
  const { orgId } = useAppUser();
  const [lista, setLista] = useState<{ id: string; name: string; status: string }[] | null>(null);
  const [indo, setIndo] = useState(false);
  const api = async (rota: string, init?: RequestInit) => {
    const r = await fetch(rota, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token ?? ''}` } });
    const b = await r.json();
    if (!r.ok || !b.success) throw new Error(b.message ?? 'O servidor não respondeu.');
    return b;
  };
  useEffect(() => {
    api('/api/admin/orgs').then((b) => setLista(b.orgs ?? b.data ?? [])).catch((e) => { toast.error('Não deu para listar as empresas', { description: erroDe(e) }); setLista([]); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const entrar = async (id: string) => {
    setIndo(true);
    try {
      await api('/api/admin/switch-org', { method: 'POST', body: JSON.stringify({ orgId: id }) });
      await getSupabase().auth.refreshSession();
      window.location.href = '/inbox';
    } catch (e) {
      toast.error('Não deu para trocar de empresa', { description: erroDe(e) });
      setIndo(false);
    }
  };
  return (
    <Janela titulo="Trocar de empresa" onFecha={onFecha}>
      {lista === null ? <Vazio>Carregando</Vazio> : lista.map((o) => (
        <div className="li" key={o.id}>
          <div><b>{o.name}</b>{o.status === 'archived' ? <small>Desativada</small> : null}</div>
          {o.id === orgId ? <Tag c="ok">Você está aqui</Tag> : <button className="btn" disabled={indo || o.status === 'archived'} onClick={() => void entrar(o.id)}>Entrar</button>}
        </div>
      ))}
    </Janela>
  );
}
