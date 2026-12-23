import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { AlertCircle, ArrowLeft, ArrowUpDown, Bot, Check, CheckCheck, ListFilter, MoreHorizontal, PanelRight } from 'lucide-react';
import { dayKey, formatDayLabel, MediaContent } from '@/components/inbox/MessageThread';
import { TemplateRestartDialog } from '@/components/inbox/TemplateRestartDialog';
import { useAppUser } from '@/app/providers/AppUserProvider';
import { useMessages, type ThreadMessage } from '@/hooks/useMessages';
import { operatorLabel } from '@/hooks/useOperators';
import { getSupabase } from '@/lib/supabase';
import { Compositor } from './Compositor';
import { FichaLateral } from './FichaLateral';
import { FILAS, IA_NOME, useConversasNovas, type Item } from './conversas-dados';
import { Antigo } from './PaginaAntiga';
import { textoDaVenda, useVendasPorContato, type Venda } from './vendas-por-contato';
import { CorrigirResposta, marcarBoa, useRevisoes, type Nota } from './revisao';
import { Campo, Carregando, Falha, Foto, ha, Janela, Menu, quando, Vazio } from './ui';

type Ordem = 'recente' | 'espera' | 'nome';
const ORDENS: Record<Ordem, string> = { recente: 'Mais recentes', espera: 'Esperando há mais tempo', nome: 'Nome' };
const TIPO: Record<string, string> = { image: 'Imagem', audio: 'Áudio', video: 'Vídeo', document: 'Documento', template: 'Modelo aprovado' };
const POR_VEZ = 60;

const previa = (i: Item) => {
  const t = i.c.lastContentType;
  if (!t) return 'Sem mensagens';
  const texto = i.c.lastMessagePreview ?? '';
  const corpo = t === 'text' || t === 'template' ? texto : TIPO[t] ?? texto;
  const de = i.c.lastDirection === 'inbound' ? '' : i.c.lastSender === 'ai' ? `${IA_NOME}: ` : 'Equipe: ';
  return de + corpo;
};

export default function Conversas() {
  const dados = useConversasNovas();
  const { itens, loading, error, naFila, conta, tags, salvas, relogio } = dados;
  const { userId } = useAppUser();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [busca, setBusca] = useState('');
  const [achadas, setAchadas] = useState<Set<string>>(new Set());
  const [canal, setCanal] = useState<'' | 'whatsapp' | 'instagram'>('');
  const [ordem, setOrdem] = useState<Ordem>('recente');
  const [filtro, setFiltro] = useState({ numero: '', quem: '', tag: '', prazo: '', arquivadas: false });
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [limite, setLimite] = useState(POR_VEZ);
  const [etiquetar, setEtiquetar] = useState(false);

  const vendas = useVendasPorContato(itens.map((i) => i.c.contact_id));
  const escolhida = params.get('conversation');
  const deQuem = params.get('contact');
  const fila = params.get('fila');

  const param = useCallback(
    (m: Record<string, string | null>) =>
      setParams((p) => {
        const n = new URLSearchParams(p);
        for (const [k, v] of Object.entries(m)) if (v) n.set(k, v); else n.delete(k);
        return n;
      }, { replace: true }),
    [setParams],
  );

  // Ao entrar sem fila: a da conversa pedida no link, ou "Sua vez" se houver
  // alguém esperando, ou Todas.
  useEffect(() => {
    if (loading) return;
    if (deQuem) {
      const i = itens.find((x) => x.c.contact_id === deQuem);
      if (i) return param({ contact: null, conversation: i.c.id, fila: i.c.archived ? 'todas' : i.fila });
      param({ contact: null });
      toast.info('Esta pessoa ainda não tem conversa.');
      return;
    }
    if (fila && (fila in FILAS || salvas.some((s) => s.id === fila))) return;
    const i = itens.find((x) => x.c.id === escolhida);
    param({ fila: i && !i.c.archived ? i.fila : conta('vez') ? 'vez' : 'todas' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, deQuem, fila, escolhida]);

  // A busca procura no nome, no telefone e no texto das mensagens.
  const termo = busca.trim().toLowerCase();
  useEffect(() => {
    if (termo.length < 3) { setAchadas(new Set()); return; }
    let vale = true;
    const t = setTimeout(async () => {
      const { data } = await getSupabase().from('messages').select('conversation_id')
        .ilike('content', `%${termo.replace(/[%\\]/g, ' ')}%`).eq('is_private_note', false).limit(500);
      if (vale) setAchadas(new Set((data ?? []).map((m) => m.conversation_id as string)));
    }, 300);
    return () => { vale = false; clearTimeout(t); };
  }, [termo]);

  const f = fila ?? 'todas';
  const lista = useMemo(() => {
    const dig = termo.replace(/\D/g, '');
    const r = itens.filter((i) => {
      if (filtro.arquivadas ? !i.c.archived : termo ? i.c.archived : !naFila(i, f)) return false;
      if (canal && i.c.channel !== canal) return false;
      if (filtro.numero && (i.c.channel !== 'whatsapp' || i.c.provider !== filtro.numero)) return false;
      if (filtro.quem && (filtro.quem === 'ia' ? i.quem !== 'ia' : filtro.quem === 'ninguem' ? i.quem !== 'ninguem' : i.quem === 'ia' || i.c.assigned_to !== filtro.quem)) return false;
      if (filtro.tag && !i.c.tagIds.includes(filtro.tag)) return false;
      if (filtro.prazo && i.prazoAcabou !== (filtro.prazo === 'passou')) return false;
      if (termo && !i.nome.toLowerCase().includes(termo) && !(i.c.contact?.email ?? '').toLowerCase().includes(termo)
        && !(dig.length >= 3 && (i.c.contact?.phone ?? '').replace(/\D/g, '').includes(dig)) && !achadas.has(i.c.id)) return false;
      return true;
    });
    const t = (s: string | null) => (s ? +new Date(s) : 0);
    if (ordem === 'nome') return r.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    if (ordem === 'espera') return r.sort((a, b) => (t(a.desde) || Infinity) - (t(b.desde) || Infinity));
    return r.sort((a, b) => t(b.c.last_message_at) - t(a.c.last_message_at));
  }, [itens, f, naFila, canal, filtro, termo, achadas, ordem]);

  useEffect(() => { setLimite(POR_VEZ); setSel(new Set()); }, [f, termo, canal, filtro]);

  // No computador, a primeira conversa da fila já abre. No celular fica a lista.
  useEffect(() => {
    if (loading || escolhida || deQuem || !fila || !window.matchMedia('(min-width: 701px)').matches) return;
    const i = lista.find((x) => !x.bloqueada);
    if (i) param({ conversation: i.c.id });
  }, [loading, escolhida, deQuem, fila, lista, param]);

  const item = itens.find((i) => i.c.id === escolhida && !i.bloqueada) ?? null;
  const naoLidas = item?.c.unread_count ?? 0;
  const { markRead } = dados;
  const marcadaNaoLida = useRef<string | null>(null);
  useEffect(() => { marcadaNaoLida.current = null; }, [escolhida]);
  useEffect(() => {
    if (item && naoLidas > 0 && marcadaNaoLida.current !== item.c.id) void markRead(item.c.id).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.c.id, naoLidas]);

  // Quem está com a conversa aberta já viu o que o sininho ia dizer dela.
  useEffect(() => {
    if (!item || !userId || !document.hasFocus()) return;
    void getSupabase().from('notifications').update({ is_read: true })
      .eq('user_id', userId).eq('conversation_id', item.c.id).eq('is_read', false).select('id')
      .then(({ data }) => { if (data?.length) window.dispatchEvent(new Event('avisos-mudaram')); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.c.id, item?.c.last_message_at, userId]);

  // Atalhos: J e K andam na lista, A assume, E fecha ou reabre, R vai para a mensagem.
  useEffect(() => {
    const tecla = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement).closest('input,textarea,select,dialog,[contenteditable],[role=dialog]') || document.querySelector('dialog[open]')) return;
      const k = e.key.toLowerCase();
      if (k === 'j' || k === 'k') {
        const livres = lista.filter((i) => !i.bloqueada);
        const alvo = livres[livres.findIndex((i) => i.c.id === escolhida) + (k === 'j' ? 1 : -1)];
        if (alvo) param({ conversation: alvo.c.id });
      } else if (item && k === 'a' && userId) void dados.passar([item.c.id], userId);
      else if (item && k === 'e') void dados.fechar([item.c.id], item.fila !== 'fechada');
      else if (k === 'r') { e.preventDefault(); document.getElementById('nv-msg')?.focus(); }
    };
    window.addEventListener('keydown', tecla);
    return () => window.removeEventListener('keydown', tecla);
  }, [lista, escolhida, item, userId, dados, param]);

  const filtros = [filtro.numero, filtro.quem, filtro.tag, filtro.prazo, filtro.arquivadas].filter(Boolean).length;
  const limpar = () => { setBusca(''); setCanal(''); setFiltro({ numero: '', quem: '', tag: '', prazo: '', arquivadas: false }); };
  const nomeFila = f in FILAS ? FILAS[f as keyof typeof FILAS] : salvas.find((s) => s.id === f)?.nome ?? 'Conversas';
  const temInstagram = Boolean(dados.ia?.active_instagram) || itens.some((i) => i.c.channel === 'instagram');
  const temUazapi = itens.some((i) => i.c.provider === 'uazapi');
  const lote = async (acao: (ids: string[]) => Promise<void>) => { await acao([...sel]); setSel(new Set()); };

  return (
    <div className={`conv ${escolhida ? 'open' : ''}`}>
      <section className="pane lst" aria-label="Lista de conversas">
        <div className="lt">
          <div>
            <div className="fq">
              <select className="in" aria-label="Fila" value={f} onChange={(e) => param({ fila: e.target.value, conversation: null })}>
                {Object.entries(FILAS).map(([k, n]) => <option key={k} value={k}>{n} ({conta(k)})</option>)}
                {salvas.map((s) => <option key={s.id} value={s.id}>{s.nome} ({conta(s.id)})</option>)}
              </select>
            </div>
            <h1>{termo ? 'Busca' : filtro.arquivadas ? 'Arquivadas' : nomeFila}</h1>
            <Menu rotulo="Ordenar" className="btn q i" botao={<ArrowUpDown />}>
              {Object.entries(ORDENS).map(([k, n]) => <button key={k} onClick={() => setOrdem(k as Ordem)}>{ordem === k ? <b>{n}</b> : n}</button>)}
            </Menu>
            <Menu rotulo="Filtrar" className={`btn ${filtros ? '' : 'q i'}`} largo botao={<><ListFilter />{filtros || ''}</>}>
              {temUazapi ? (
                <Campo rotulo="Número do WhatsApp">
                  <select className="in" value={filtro.numero} onChange={(e) => setFiltro({ ...filtro, numero: e.target.value })}>
                    <option value="">Qualquer um</option><option value="zernio">Número oficial</option><option value="uazapi">Número por QR code</option>
                  </select>
                </Campo>
              ) : null}
              <Campo rotulo="Quem atende">
                <select className="in" value={filtro.quem} onChange={(e) => setFiltro({ ...filtro, quem: e.target.value })}>
                  <option value="">Qualquer um</option><option value="ia">{IA_NOME}</option><option value="ninguem">Ninguém ainda</option>
                  {dados.operators.map((o) => <option key={o.user_id} value={o.user_id}>{o.user_id === userId ? 'Você' : operatorLabel(o)}</option>)}
                </select>
              </Campo>
              <Campo rotulo="Etiqueta">
                <select className="in" value={filtro.tag} onChange={(e) => setFiltro({ ...filtro, tag: e.target.value })}>
                  <option value="">Qualquer uma</option>{tags.tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </Campo>
              <Campo rotulo="Última mensagem da pessoa">
                <select className="in" value={filtro.prazo} onChange={(e) => setFiltro({ ...filtro, prazo: e.target.value })}>
                  <option value="">Qualquer hora</option><option value="ate">Até 24 horas</option><option value="passou">Passou de 24 horas</option>
                </select>
              </Campo>
              <label className="ac"><input type="checkbox" checked={filtro.arquivadas} onChange={(e) => setFiltro({ ...filtro, arquivadas: e.target.checked })} />Ver arquivadas</label>
            </Menu>
          </div>
          <input className="in s" type="search" value={busca} onChange={(e) => setBusca(e.target.value)} aria-label="Buscar conversas" placeholder="Nome, telefone ou mensagem" />
          {temInstagram ? <div className="chips">
            {([['', 'Todos'], ['whatsapp', 'WhatsApp'], ['instagram', 'Instagram']] as const).map(([k, n]) => (
              <button key={k} className="chip" aria-pressed={canal === k} onClick={() => setCanal(k)}>{n}</button>
            ))}
          </div> : null}
        </div>
        {error ? <Falha texto={error} onTenta={() => void dados.reload()} /> : null}
        <div className={`list ${sel.size ? 'sel' : ''}`}>
          {loading ? <Carregando /> : lista.slice(0, limite).map((i) => (
            <Linha
              key={i.c.id} i={i} venda={vendas.get(i.c.contact_id)} agora={relogio} aberta={i.c.id === escolhida} mostraFila={f === 'todas' || Boolean(termo) || filtro.arquivadas}
              marcada={sel.has(i.c.id)} onAbre={() => param({ conversation: i.c.id })}
              onMarca={() => setSel((s) => { const n = new Set(s); if (!n.delete(i.c.id)) n.add(i.c.id); return n; })}
            />
          ))}
          {lista.length > limite ? <div className="emp"><button className="btn" onClick={() => setLimite(limite + POR_VEZ)}>Mostrar mais ({lista.length - limite})</button></div> : null}
          {!loading && !lista.length ? (
            <Vazio>
              {termo ? 'Nenhuma conversa com essa busca.' : filtros || canal ? 'Nenhuma conversa com esses filtros.' : f === 'vez' ? 'Ninguém esperando resposta agora.' : 'Nenhuma conversa nesta fila agora.'}
              {termo || filtros || canal ? <button className="btn" onClick={limpar}>Limpar busca e filtros</button>
                : f !== 'todas' ? <button className="btn" onClick={() => param({ fila: 'todas' })}>Ver todas</button> : null}
            </Vazio>
          ) : null}
        </div>
        {sel.size ? (
          <div className="bulk">
            <b>{sel.size} {sel.size > 1 ? 'selecionadas' : 'selecionada'}</b>
            <button className="btn" onClick={() => userId && void lote((ids) => dados.passar(ids, userId))}>Assumir</button>
            <button className="btn" onClick={() => void lote((ids) => dados.passar(ids, 'ia'))}>Para a {IA_NOME}</button>
            <button className="btn" onClick={() => setEtiquetar(true)}>Etiqueta</button>
            <button className="btn" onClick={() => void lote((ids) => dados.fechar(ids, true))}>Fechar</button>
            <button className="btn" onClick={() => void lote((ids) => dados.arquivar(ids, !filtro.arquivadas))}>{filtro.arquivadas ? 'Tirar do arquivo' : 'Arquivar'}</button>
            <button className="btn q" onClick={() => setSel(new Set())}>Cancelar</button>
          </div>
        ) : null}
      </section>

      {item ? (
        <Chat key={item.c.id} item={item} onVolta={() => param({ conversation: null })} onFicha={() => navigate(`/contacts/${item.c.contact_id}`)}
          onNaoLida={() => { marcadaNaoLida.current = item.c.id; void dados.mudar([item.c.id], { unread_count: 1 }, 'Marcada como não lida.'); }} />
      ) : (
        <section className="pane cha"><Vazio>{loading ? 'Carregando' : 'Escolha uma conversa na lista.'}</Vazio></section>
      )}

      {etiquetar ? (
        <Janela titulo={`Colocar etiqueta em ${sel.size} ${sel.size > 1 ? 'conversas' : 'conversa'}`} onFecha={() => setEtiquetar(false)}>
          <div className="row-t">
            {tags.tags.map((t) => (
              <button key={t.id} className="chip" onClick={async () => {
                const contatos = [...new Set(itens.filter((i) => sel.has(i.c.id)).map((i) => i.c.contact_id))];
                const { error: e } = await getSupabase().from('contact_tags').upsert(contatos.map((contact_id) => ({ contact_id, tag_id: t.id })), { onConflict: 'contact_id,tag_id' });
                setEtiquetar(false);
                if (e) return toast.error('Não deu para colocar a etiqueta', { description: e.message });
                toast.success(`Etiqueta colocada: ${t.name}`);
                setSel(new Set());
                await dados.reload();
              }}>{t.name}</button>
            ))}
            {!tags.tags.length ? <p className="hint">Crie a primeira etiqueta em Pessoas.</p> : null}
          </div>
        </Janela>
      ) : null}
    </div>
  );
}

function Linha({ i, venda, agora, aberta, marcada, mostraFila, onAbre, onMarca }: {
  i: Item; venda?: Venda; agora: number; aberta: boolean; marcada: boolean; mostraFila: boolean; onAbre: () => void; onMarca: () => void;
}) {
  const un = i.c.unread_count;
  if (i.bloqueada) {
    return (
      <div className="row presa colegas">
        <Foto nome={i.nome} src={i.c.contact?.profile_pic_url} canal={i.c.channel} />
        <div><b>{i.nome}</b><div className="pv">{i.motivo || 'Com outra pessoa da equipe'}</div></div>
        <div className="r"><time>{quando(i.c.last_message_at)}</time></div>
      </div>
    );
  }
  return (
    <div className={`row ${i.fila} ${aberta ? 'on' : ''} ${un ? 'un' : ''}`}>
      <label className="av-l">
        <Foto nome={i.nome} src={i.c.contact?.profile_pic_url} canal={i.c.channel} />
        <input type="checkbox" checked={marcada} onChange={onMarca} aria-label={`Selecionar ${i.nome}`} />
      </label>
      <button className="abre" onClick={onAbre} aria-current={aberta || undefined}>
        <b>{i.nome}{un ? <span className="tag marca" aria-label={`${un} não lidas`}>{un}</span> : null}</b>
        <span className="pv">{previa(i)}</span>
        {venda && textoDaVenda(venda) ? <span className="pv cv-venda">{textoDaVenda(venda)}</span> : null}
      </button>
      <div className="r">
        <time>{quando(i.c.last_message_at)}</time>
        {i.desde ? <span className="tag" title="Tempo esperando resposta">{ha(i.desde, agora)}</span> : null}
      </div>
      <div className="row-t">
        {/* "IA cuidando" é o normal e fica de fora: o aviso aparece só quando foge disso. */}
        {mostraFila && i.fila !== 'atendente' ? <span className="tag">{FILAS[i.fila]}</span> : i.motivo ? <span className="tag">{i.motivo}</span> : null}
        {venda?.etapa ? <span className="tag cinza">{venda.etapa}</span> : null}
      </div>
    </div>
  );
}

function Chat({ item, onVolta, onFicha, onNaoLida }: { item: Item; onVolta: () => void; onFicha: () => void; onNaoLida: () => void }) {
  const dados = useConversasNovas();
  const { userId } = useAppUser();
  const { c } = item;
  const { messages, loading, error, reload, sendText, retry, dismissFailed } = useMessages(c.id);
  const [dadosAbertos, setDadosAbertos] = useState(false);
  const [modelo, setModelo] = useState(false);
  const [corrigir, setCorrigir] = useState<ThreadMessage | null>(null);
  const fim = useRef<HTMLDivElement>(null);
  const [notas, marcaNota] = useRevisoes(useMemo(() => messages.filter((m) => m.sender_type === 'ai' && !m._tempId).map((m) => m.id), [messages]));
  const insta = c.channel === 'instagram';
  const fechada = item.fila === 'fechada';

  useEffect(() => {
    const el = fim.current?.parentElement;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, loading]);

  const opcoes: [string, string, string][] = [
    ['ia', IA_NOME, 'Responde sozinha, em nome do atendimento'],
    ...(userId ? [[userId, 'Eu atendo', `A ${IA_NOME} fica em silêncio`] as [string, string, string]] : []),
    ...dados.operators.filter((o) => o.user_id !== userId).map((o) => [o.user_id, operatorLabel(o), `A ${IA_NOME} fica em silêncio`] as [string, string, string]),
  ];
  const agora = item.quem === 'ia' ? 'ia' : c.assigned_to;
  // Sem responsável na plataforma, mas a última resposta saiu do WhatsApp do celular:
  // alguém já está atendendo, então o botão não chama ninguém para assumir.
  const ultimaResposta = [...messages].reverse().find((m) => m.direction === 'outbound' && !m.is_private_note && m.sender_type !== 'system');
  const peloCelular = item.quem !== 'ia' && !c.assigned_to && ultimaResposta?.sender_type === 'owner';
  const nomeAtual = item.quem === 'ia' ? <><Bot />Atende: {IA_NOME}</>
    : c.assigned_to ? `Atende: ${dados.nomeDe(c.assigned_to)}`
    : peloCelular ? 'Atendida pelo celular' : 'Assumir';

  return (
    <>
      <section className="pane cha" aria-label={`Conversa com ${item.nome}`}>
        <div className="hd">
          <button className="btn q i mo bk" onClick={onVolta} aria-label="Voltar para a lista"><ArrowLeft /></button>
          <div className="who">
            <b>{item.nome}</b>
            <small>{[insta ? 'Instagram' : c.provider === 'uazapi' ? 'WhatsApp por QR code' : 'WhatsApp oficial', item.contato !== item.nome ? item.contato : ''].filter(Boolean).join(', ')}</small>
          </div>
          <Menu rotulo="Quem atende" className={`btn ${agora || peloCelular ? '' : 'p'}`} botao={nomeAtual}>
            {opcoes.map(([k, n, d]) => (
              <button key={k} onClick={() => void dados.passar([c.id], k)}><span>{k === agora ? <b>{n}</b> : n}<small>{d}</small></span></button>
            ))}
          </Menu>
          <button className="btn hid" onClick={() => void dados.fechar([c.id], !fechada)}>{fechada ? 'Reabrir' : 'Fechar'}</button>
          <button className="btn i mo dt" onClick={() => setDadosAbertos(true)} aria-label="Dados da pessoa"><PanelRight /></button>
          <Menu rotulo="Mais ações" botao={<MoreHorizontal />}>
            <button onClick={() => void dados.fechar([c.id], !fechada)}>{fechada ? 'Reabrir conversa' : 'Fechar conversa'}</button>
            <button onClick={onNaoLida}>Marcar como não lida</button>
            {!insta ? <button onClick={() => setModelo(true)}>Enviar modelo aprovado</button> : null}
            <button onClick={onFicha}>Abrir ficha completa</button>
            <hr />
            <button onClick={() => void dados.arquivar([c.id], !c.archived)}>{c.archived ? 'Tirar do arquivo' : 'Arquivar'}</button>
          </Menu>
        </div>
        {item.fila === 'vez' ? (
          <div className="alert vez"><span>{item.motivo}</span><span>Esperando há {ha(item.desde, dados.relogio)}</span></div>
        ) : null}
        {c.pinned_note ? <div className="fixa"><b>Nota fixa</b> {c.pinned_note}</div> : null}
        <div className="th" tabIndex={0} aria-label="Mensagens">
          {error ? <Falha texto={error} onTenta={() => void reload()} /> : null}
          {loading ? <Carregando /> : messages.map((m, n) => (
            <Bolha
              key={m._key ?? m.id} m={m} dia={n === 0 || dayKey(m.created_at) !== dayKey(messages[n - 1].created_at)}
              autor={m.sender_type === 'ai' ? IA_NOME : m.sender_type === 'owner' ? 'Pelo celular' : m.sender_id ? dados.nomeDe(m.sender_id) : 'Equipe'}
              onRetry={retry} onDescarta={dismissFailed}
              nota={notas[m.id]}
              onBoa={() => void marcarBoa(m.id).then((ok) => { if (ok) marcaNota(m.id, 'boa'); })} onCorrige={() => setCorrigir(m)}
            />
          ))}
          {!loading && !messages.length && !error ? <Vazio>Nenhuma mensagem nesta conversa.</Vazio> : null}
          <div ref={fim} />
        </div>
        <Compositor item={item} enviar={sendText} onModelo={() => setModelo(true)} />
      </section>
      <section className="pane det" aria-label="Dados da pessoa"><FichaLateral item={item} /></section>
      {dadosAbertos ? (
        <Janela titulo="Dados da pessoa" gaveta onFecha={() => setDadosAbertos(false)}><FichaLateral item={item} /></Janela>
      ) : null}
      {corrigir ? (
        <CorrigirResposta
          id={corrigir.id} resposta={corrigir.content ?? ''}
          pergunta={[...messages].reverse().find((m) => m.direction === 'inbound' && m.created_at < corrigir.created_at)?.content ?? null}
          onFecha={() => setCorrigir(null)}
          onSalvo={() => marcaNota(corrigir.id, 'corrigir')}
        />
      ) : null}
      <Antigo><TemplateRestartDialog open={modelo} onClose={() => setModelo(false)} conversationId={c.id} /></Antigo>
    </>
  );
}

function Bolha({ m, dia, autor, nota, onRetry, onDescarta, onBoa, onCorrige }: {
  m: ThreadMessage; dia: boolean; autor: string; nota?: Nota; onRetry: (t: string) => void; onDescarta: (t: string) => void; onBoa: () => void; onCorrige: () => void;
}) {
  const hora = new Date(m.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const separador = dia ? <span className="day">{formatDayLabel(m.created_at)}</span> : null;
  if (m.sender_type === 'system') return <>{separador}<div className="m e">{m.content}</div></>;
  const tipo = m.is_private_note ? 'o' : m.direction === 'inbound' ? 'l' : m.sender_type === 'ai' ? 's' : 't';
  const falhou = m._state === 'failed' || m.meta_status === 'failed';
  const texto = m.content_type === 'text' || m.content_type === 'note' || m.content_type === 'template';
  return (
    <>
      {separador}
      <div className={`m ${tipo} ${falhou ? 'err' : ''}`}>
        {texto ? <span className="tx">{m.content}</span> : <MediaContent message={m} />}
        <small>
          {tipo === 's' ? <Bot aria-hidden /> : null}
          {tipo === 'o' ? `Nota da equipe. ${autor}, ` : tipo === 'l' ? '' : `${autor}, `}{m._state === 'pending' ? 'enviando' : hora}
          {m.content_type === 'template' ? ', modelo aprovado' : ''}
          {tipo !== 'l' && tipo !== 'o' && !falhou && m.meta_status ? (
            <span title={m.meta_status === 'read' ? 'Lida' : m.meta_status === 'delivered' ? 'Entregue' : 'Enviada'}>
              {m.meta_status === 'sent' ? <Check /> : <CheckCheck className={m.meta_status === 'read' ? 'lida' : ''} />}
            </span>
          ) : null}
        </small>
        {falhou ? (
          <span className="falha"><AlertCircle />{m._state === 'failed' ? 'Não foi enviada.' : `Não foi entregue. ${m.error_reason ?? ''}`}
            {m._tempId && m._state === 'failed' ? <><button className="lk" onClick={() => onRetry(m._tempId!)}>Tentar de novo</button><button className="lk" onClick={() => onDescarta(m._tempId!)}>Descartar</button></> : null}
          </span>
        ) : null}
        {tipo === 's' && texto && !falhou ? (
          <span className="rev">
            {nota === 'boa' ? <span className="feito"><Check />Marcada como boa</span> : nota === 'corrigir' ? <span className="feito">Em correção</span> : nota === 'ajustada' ? <span className="feito"><Check />Ajustada</span> : <button className="lk" onClick={onBoa}>Boa resposta</button>}
            {nota === 'corrigir' ? null : <button className="lk" onClick={onCorrige}>Corrigir</button>}
          </span>
        ) : null}
      </div>
    </>
  );
}

