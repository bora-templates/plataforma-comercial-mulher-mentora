import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { Plus } from 'lucide-react';
import { DealDrawer } from '@/components/funil/DealDrawer';
import { FunilManager } from '@/components/funil/FunilManager';
import { applyFunilFilters, EMPTY_FILTERS, FunilFilters, sortFunilDeals, type FunilFilterState, type FunilSort } from '@/components/funil/FunilFilters';
import { useAppUser } from '@/app/providers/AppUserProvider';
import { usePipeline } from '@/hooks/usePipeline';
import { getSupabase } from '@/lib/supabase';
import { dueTone, type Deal, type Stage } from '@/types/crm';
import { IA_NOME, useConversasNovas, type Item } from './conversas-dados';
import { NaoFechou } from './FichaLateral';
import { Antigo } from './PaginaAntiga';
import { brl, Campo, Carregando, Falha, ha, Janela, Tag, telefone, Topo, Vazio } from './ui';

const POR_VEZ = 20;
// Etapa sem cor escolhida ganha uma pela posição. Ganho é sempre verde e perda, vermelho.
const CORES = ['#3f7ff0', '#8e5be8', '#e59a13', '#d6336c', '#c2590c'];
const nomeDoCard = (d: Deal) => d.contact?.name?.trim() || telefone(d.contact?.phone) || 'Sem nome';
const produtoDoCard = (d: Deal) => (d.products?.length ? d.products.map((p) => p.name).join(', ') : d.title.trim() === nomeDoCard(d) ? 'Produto ainda não definido' : d.title);

export default function Funil() {
  const funil = usePipeline();
  const { pipelines, pipeline, stages, deals, nextActionByDeal, convByContact, loading, error, reload, moveDeal, select, selectedId } = funil;
  const { role } = useAppUser();
  const { itens, operators, nomeDe } = useConversasNovas();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [busca, setBusca] = useState('');
  const [quem, setQuem] = useState('');
  const [filtros, setFiltros] = useState<FunilFilterState>(EMPTY_FILTERS);
  const [ordem, setOrdem] = useState<FunilSort>('recente');
  const [sobre, setSobre] = useState<string | null>(null);
  const [arrasta, setArrasta] = useState<string | null>(null);
  const [limites, setLimites] = useState<Record<string, number>>({});
  const [janela, setJanela] = useState<null | 'etapas' | 'arquivadas' | 'nova'>(null);
  const [perdido, setPerdido] = useState<{ d: Deal; etapa: Stage } | null>(null);

  const aberto = deals.find((d) => d.id === params.get('deal')) ?? null;
  const abrir = (id: string | null) => setParams(id ? { deal: id } : {}, { replace: true });

  const conversa = useMemo(() => {
    const m = new Map<string, Item>();
    for (const i of itens) if (!m.has(i.c.contact_id)) m.set(i.c.contact_id, i);
    return m;
  }, [itens]);

  const noQuadro = useMemo(() => {
    const t = busca.trim().toLowerCase();
    return sortFunilDeals(applyFunilFilters(deals.filter((d) => !d.archived_at), filtros, nextActionByDeal, convByContact), ordem).filter((d) => {
      if (t && !`${nomeDoCard(d)} ${produtoDoCard(d)} ${d.contact?.phone ?? ''}`.toLowerCase().includes(t)) return false;
      if (!quem) return true;
      const i = conversa.get(d.contact_id);
      return quem === 'ia' ? i?.quem === 'ia' : i?.quem !== 'ia' && i?.c.assigned_to === quem;
    });
  }, [deals, filtros, nextActionByDeal, convByContact, ordem, busca, quem, conversa]);

  const soma = (l: Deal[]) => l.reduce((s, d) => s + (Number(d.value) || 0), 0);
  const arquivados = deals.filter((d) => d.archived_at);

  const mover = async (id: string, etapaId: string, motivo?: string) => {
    const d = deals.find((x) => x.id === id);
    const etapa = stages.find((s) => s.id === etapaId);
    if (!d || !etapa || d.stage_id === etapaId) return;
    if (etapa.is_lost && motivo === undefined) return setPerdido({ d, etapa });
    const antes = d.stage_id;
    const era = { won_at: d.won_at, lead_type: d.lead_type };
    if (!(await moveDeal(id, etapaId))) return void toast.error('Não deu para mover', { description: 'O card voltou para a etapa em que estava. Tente de novo.' });
    if (motivo) await getSupabase().from('deals').update({ lost_reason: motivo }).eq('id', id);
    toast.success(`${nomeDoCard(d)} foi para ${etapa.name}.`, antes ? { action: { label: 'Desfazer', onClick: () => void moveDeal(id, antes, era) } } : undefined);
  };

  return (
    <div className="pg full">
      <Topo titulo="Funil" texto={`${brl(soma(noQuadro.filter((d) => d.status === 'open')))} em aberto e ${brl(soma(noQuadro.filter((d) => d.status === 'won')))} em vendas fechadas`}>
        {pipelines.length > 1 ? (
          <select className="in auto" aria-label="Funil" value={selectedId ?? ''} onChange={(e) => select(e.target.value)}>
            {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        ) : null}
        {arquivados.length ? <button className="btn" onClick={() => setJanela('arquivadas')}>Arquivadas ({arquivados.length})</button> : null}
        {role === 'admin' ? <button className="btn" onClick={() => setJanela('etapas')}>Editar etapas</button> : null}
        <button className="btn p" onClick={() => setJanela('nova')} disabled={!stages.length}><Plus />Nova venda</button>
      </Topo>
      <div className="tools">
        <input className="in s" type="search" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Nome, telefone ou produto" aria-label="Buscar no funil" />
        <select className="in" aria-label="Quem atende" value={quem} onChange={(e) => setQuem(e.target.value)}>
          <option value="">Todos que atendem</option><option value="ia">{IA_NOME}</option>
          {operators.map((o) => <option key={o.user_id} value={o.user_id}>{nomeDe(o.user_id)}</option>)}
        </select>
      </div>
      <Antigo><FunilFilters filters={filtros} onChange={setFiltros} sort={ordem} onSortChange={setOrdem} /></Antigo>
      {error ? <Falha texto={error} onTenta={() => void reload()} /> : null}
      {loading && !deals.length ? <Carregando /> : !pipeline ? <Vazio>Nenhum funil criado ainda.</Vazio> : (
        <div className="kan">
          {stages.map((e, n) => {
            const l = noQuadro.filter((d) => d.stage_id === e.id);
            const lim = limites[e.id] ?? POR_VEZ;
            return (
              <section
                key={e.id} className={`k ${sobre === e.id ? 'drop' : ''}`} style={{ '--kc': e.color ?? (e.is_won ? '#22a55f' : e.is_lost ? '#d64545' : CORES[n % CORES.length]) } as CSSProperties} aria-label={e.name}
                onDragOver={(ev) => { ev.preventDefault(); setSobre(e.id); }}
                onDragLeave={(ev) => { if (!ev.currentTarget.contains(ev.relatedTarget as Node)) setSobre(null); }}
                onDrop={() => { setSobre(null); if (arrasta) void mover(arrasta, e.id); setArrasta(null); }}
              >
                <h3><span>{e.name}</span><span className="n">{l.length}</span></h3>
                <small>{brl(soma(l))}</small>
                {l.slice(0, lim).map((d) => (
                  <Card
                    key={d.id} d={d} conv={conversa.get(d.contact_id)} prazo={nextActionByDeal[d.id]} etapas={stages}
                    atende={((i) => (!i ? 'Sem conversa' : i.quem === 'ia' ? IA_NOME : nomeDe(i.c.assigned_to)))(conversa.get(d.contact_id))}
                    onMove={(x) => void mover(d.id, x)} onConversa={() => navigate(`/inbox?conversation=${conversa.get(d.contact_id)?.c.id}`)}
                    onAbre={() => abrir(d.id)}
                    onPega={() => setArrasta(d.id)} onSolta={() => { setArrasta(null); setSobre(null); }} />
                ))}
                {l.length > lim ? <button className="btn" onClick={() => setLimites({ ...limites, [e.id]: lim + POR_VEZ })}>Mostrar mais ({l.length - lim})</button> : null}
                {!l.length ? <p className="hint">Ninguém aqui</p> : null}
              </section>
            );
          })}
        </div>
      )}

      {aberto ? (
        <Antigo>
          <DealDrawer deal={aberto} stages={stages} pipelines={pipelines} isAdmin={role === 'admin'} onClose={() => abrir(null)} onStageChange={moveDeal} onChanged={reload} />
        </Antigo>
      ) : null}
      {janela === 'etapas' ? <Antigo><FunilManager funil={funil} onClose={() => setJanela(null)} /></Antigo> : null}
      {janela === 'arquivadas' ? (
        <Janela titulo="Vendas arquivadas" gaveta onFecha={() => setJanela(null)}>
          {arquivados.map((d) => (
            <div className="li" key={d.id}>
              <div><b>{nomeDoCard(d)}</b><small>{produtoDoCard(d)}, {brl(Number(d.value) || 0)}</small></div>
              <button className="btn" onClick={() => void funil.unarchiveDeal(d.id)}>Trazer de volta</button>
            </div>
          ))}
          {!arquivados.length ? <Vazio>Nenhuma venda arquivada.</Vazio> : null}
        </Janela>
      ) : null}
      {janela === 'nova' ? <NovaVenda etapas={stages} onFecha={() => setJanela(null)} onCria={async (v) => { await funil.createDeal(v); await reload(); }} /> : null}
      {perdido ? (
        <NaoFechou nome={nomeDoCard(perdido.d)} onFecha={() => setPerdido(null)} onConfirma={(m) => { const p = perdido; setPerdido(null); void mover(p.d.id, p.etapa.id, m); }} />
      ) : null}
    </div>
  );
}

function Card({ d, conv, prazo, etapas, atende, onMove, onConversa, onAbre, onPega, onSolta }: {
  d: Deal; conv?: Item; prazo?: string; etapas: Stage[]; atende: string; onMove: (etapa: string) => void; onConversa: () => void; onAbre: () => void; onPega: () => void; onSolta: () => void }) {
  const tom = prazo ? dueTone(prazo) : null;
  return (
    <div className="kd" draggable onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', d.id); onPega(); }} onDragEnd={onSolta}>
      <button className="abre" onClick={onAbre}><b>{nomeDoCard(d)}</b><span className="c">{produtoDoCard(d)}</span></button>
      {d.status === 'lost' && d.lost_reason ? <span className="c">{d.lost_reason}</span> : null}
      {conv?.fila === 'vez' || prazo || d.tags?.length ? (
        <span className="row-t">
          {conv?.fila === 'vez' ? <Tag c="vez">Precisa de resposta, {ha(conv.desde)}</Tag> : null}
          {prazo ? <Tag c={tom === 'overdue' ? 'bad' : tom === 'today' ? 'vez' : 'cinza'}>{new Date(prazo).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</Tag> : null}
          {d.tags?.slice(0, 2).map((t) => <Tag c="cinza" key={t.id}><i className="dot" style={{ background: t.color }} />{t.name}</Tag>)}
        </span>
      ) : null}
      <span className="kf"><span>{atende}</span>{brl(Number(d.value) || 0)}</span>
      <span className="ka">
        <select aria-label={`Mover ${nomeDoCard(d)} para`} value={d.stage_id ?? ''} onChange={(e) => onMove(e.target.value)}>
          {etapas.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        {conv && !conv.bloqueada ? <button className="lk" onClick={onConversa}>Conversa</button> : null}
      </span>
    </div>
  );
}

function NovaVenda({ etapas, onFecha, onCria }: {
  etapas: Stage[]; onFecha: () => void; onCria: (v: { title: string; contact_id: string; value: number; stage_id: string }) => Promise<void>;
}) {
  const [q, setQ] = useState('');
  const [achadas, setAchadas] = useState<{ id: string; name: string | null; phone: string | null }[]>([]);
  const [pessoa, setPessoa] = useState<{ id: string; nome: string } | null>(null);
  const [titulo, setTitulo] = useState('');
  const [valor, setValor] = useState('');
  const [etapa, setEtapa] = useState(etapas[0]?.id ?? '');
  const [salvando, setSalvando] = useState(false);
  useEffect(() => {
    const t = setTimeout(async () => {
      const s = q.trim().replace(/[%,()"\\]/g, ' ').trim();
      const dig = q.replace(/\D/g, '');
      let c = getSupabase().from('contacts').select('id, name, phone').order('updated_at', { ascending: false }).limit(6);
      if (s) c = c.or([`name.ilike.%${s}%`, ...(dig.length >= 4 ? [`phone.ilike.%${dig}%`] : [])].join(','));
      setAchadas((await c).data ?? []);
    }, 200);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <Janela titulo="Nova venda" onFecha={onFecha} pe={<><button className="btn" onClick={onFecha}>Cancelar</button>
      <button className="btn p" disabled={!pessoa || !titulo.trim() || salvando} onClick={async () => {
        setSalvando(true);
        await onCria({ title: titulo.trim(), contact_id: pessoa!.id, value: Number(valor.replace(/\./g, '').replace(',', '.')) || 0, stage_id: etapa });
        onFecha();
        toast.success('Venda criada no funil.');
      }}>Criar</button></>}>
      {pessoa ? (
        <div className="kv"><span>Pessoa</span><span>{pessoa.nome} <button className="lk hint" onClick={() => setPessoa(null)}>Trocar</button></span></div>
      ) : (
        <div>
          <Campo rotulo="Pessoa" dica="Para alguém novo, cadastre antes em Pessoas."><input className="in" autoFocus type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nome ou telefone" /></Campo>
          {achadas.map((p) => {
            const nome = p.name || telefone(p.phone) || 'Sem nome';
            return <div className="li" key={p.id}><div>{nome}<small>{telefone(p.phone)}</small></div><button className="btn" onClick={() => setPessoa({ id: p.id, nome })}>Escolher</button></div>;
          })}
        </div>
      )}
      <Campo rotulo="Produto ou assunto"><input className="in" value={titulo} onChange={(e) => setTitulo(e.target.value)} placeholder="Plano anual" /></Campo>
      <div className="fg">
        <Campo rotulo="Valor"><input className="in" inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} placeholder="297,00" /></Campo>
        <Campo rotulo="Etapa"><select className="in" value={etapa} onChange={(e) => setEtapa(e.target.value)}>{etapas.filter((s) => !s.is_lost).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Campo>
      </div>
    </Janela>
  );
}
