import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { usePipeline } from '@/hooks/usePipeline';
import { getSupabase } from '@/lib/supabase';
import type { Deal } from '@/types/crm';
import { IA_NOME, useConversasNovas, type Item } from './conversas-dados';
import { PEDIDO_CAMPOS, prazoDe, quemPediu, type Pedido } from './ContatoReembolso';
import { brl, Carregando, Falha, ha, telefone, Topo, Vazio } from './ui';

const DIA = 86_400_000;
const MOSTRAR = 6;
// Frases que a IA usa quando não tem a resposta nas instruções nem nos materiais.
const NAO_SOUBE = 'não tenho (essa|esta) informação|não tenho (isso|essa) confirmad|vou confirmar com|preciso confirmar com|não sei (te )?(informar|dizer)';

interface Venda { grupo: string; valor: number; won_at: string }
interface Caminho { escreveram: number; receberam_valor: number; receberam_link: number; compraram: number }
type Tipo = 'responder' | 'reembolso' | 'venda' | 'ensinar';
interface Acao { chave: string; tipo: Tipo; titulo: string; texto: string; botao: string; para: string }
const TIPOS: Record<Tipo, [string, string]> = {
  responder: ['Responder', 'vez'], reembolso: ['Reembolso', 'rosa'], venda: ['Fechar venda', 'atendente'], ensinar: [`Ensinar a ${IA_NOME}`, 'espera'],
};
const DA_IA = ['link', 'conversou', 'so_recebeu'];
const reais = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
const diaDe = (iso: string | Date) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const contraOntem = (hoje: number, ontem: number) => hoje === ontem ? <span className="res-rot">igual a ontem</span>
  : <span className={hoje > ontem ? 'up' : 'dn'}>{`${brl(Math.abs(hoje - ontem))} ${hoje > ontem ? 'acima' : 'abaixo'} de ontem`}</span>;
interface Escreveu { conversation_id: string; created_at: string }
interface Duvida { conversation_id: string; content: string; created_at: string }

const conversaDe = (id: string) => `/inbox?fila=todas&conversation=${id}`;

export default function Hoje() {
  const { itens, loading: lendoConversas, relogio } = useConversasNovas();
  const { deals, stages, loading: lendoFunil, error: erroFunil, reload } = usePipeline();
  const [vendas, setVendas] = useState<Venda[] | null>(null);
  const [pedidos, setPedidos] = useState<Pedido[] | null>(null);
  const [duvidas, setDuvidas] = useState<Duvida[] | null>(null);
  const [escreveram, setEscreveram] = useState<Escreveu[] | null>(null);
  const [caminho, setCaminho] = useState<Caminho | null>(null);
  const [filtro, setFiltro] = useState<Tipo | 'tudo'>('tudo');
  const [todas, setTodas] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    setErro(null);
    const db = getSupabase();
    const semana = new Date(`${diaDe(new Date(Date.now() - 6 * DIA))}T00:00:00-03:00`).toISOString();
    const agora = new Date().toISOString();
    const [v, p, d, e, c] = await Promise.all([
      db.rpc('sales_detail', { p_from: semana, p_to: agora }),
      db.from('refund_requests').select(PEDIDO_CAMPOS).gte('requested_at', new Date(Date.now() - 7 * DIA).toISOString()).order('requested_at', { ascending: false }),
      db.from('messages').select('conversation_id, content, created_at').eq('sender_type', 'ai').filter('content', 'imatch', NAO_SOUBE)
        .gte('created_at', new Date(Date.now() - 2 * DIA).toISOString()).order('created_at', { ascending: false }).limit(30),
      db.from('messages').select('conversation_id, created_at').eq('direction', 'inbound')
        .gte('created_at', new Date(Date.now() - 3 * DIA).toISOString()).order('created_at', { ascending: false }).limit(1000),
      db.rpc('conversation_funnel', { p_from: semana, p_to: agora }),
    ]);
    const falha = v.error ?? p.error ?? d.error ?? e.error ?? c.error;
    if (falha) { setErro(falha.message); return; }
    setVendas((v.data ?? []) as Venda[]);
    setPedidos((p.data ?? []) as unknown as Pedido[]);
    setDuvidas((d.data ?? []) as Duvida[]);
    setEscreveram((e.data ?? []) as Escreveu[]);
    setCaminho(((c.data ?? []) as Caminho[])[0] ?? null);
  }, []);
  useEffect(() => { void carregar(); }, [carregar]);

  const vivas = useMemo(() => itens.filter((i) => !i.c.archived), [itens]);
  const responder = useMemo(
    () => vivas.filter((i) => i.fila === 'vez').sort((a, b) => Date.parse(a.desde ?? '') - Date.parse(b.desde ?? '')),
    [vivas],
  );

  // Quando cada pessoa escreveu pela última vez (a lista vem da mais nova para a mais antiga).
  const falou = useMemo(() => {
    const m = new Map<string, string>();
    for (const x of escreveram ?? []) if (!m.has(x.conversation_id)) m.set(x.conversation_id, x.created_at);
    return m;
  }, [escreveram]);

  // Quem está nas duas últimas etapas abertas do funil e escreveu nos últimos 3 dias.
  const quase = useMemo(() => {
    const finais = stages.filter((s) => !s.is_won && !s.is_lost).sort((a, b) => a.position - b.position).slice(-2);
    const porContato = new Map<string, Item>();
    for (const i of vivas) if (!porContato.has(i.c.contact_id)) porContato.set(i.c.contact_id, i);
    const vistos = new Set<string>();
    const lista: { d: Deal; i: Item; etapa: string }[] = [];
    for (const d of deals) {
      const etapa = finais.find((s) => s.id === d.stage_id);
      const i = porContato.get(d.contact_id);
      if (!etapa || !i || d.archived_at || d.won_at || i.fila === 'vez' || i.fila === 'fechada' || vistos.has(d.contact_id)) continue;
      if (!falou.has(i.c.id)) continue;
      vistos.add(d.contact_id);
      lista.push({ d, i, etapa: etapa.name });
    }
    return lista.sort((a, b) => Date.parse(falou.get(b.i.c.id)!) - Date.parse(falou.get(a.i.c.id)!));
  }, [deals, stages, vivas, falou]);

  const semResposta = useMemo(() => {
    const vistos = new Set<string>();
    return (duvidas ?? []).filter((d) => !vistos.has(d.conversation_id) && vistos.add(d.conversation_id));
  }, [duvidas]);

  const titulo = <Topo titulo="Hoje" texto={new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: 'numeric', month: 'long' })} />;
  if (erro || erroFunil) return <div className="pg">{titulo}<Falha texto={(erro ?? erroFunil)!} onTenta={() => { void carregar(); void reload(); }} /></div>;
  if (lendoConversas || lendoFunil || !vendas || !pedidos || !escreveram) return <div className="pg">{titulo}<Carregando /></div>;

  const nomeDe = (id: string) => vivas.find((i) => i.c.id === id)?.nome ?? 'alguém';
  const produto = (d: Deal) => [d.products?.length ? d.products.map((p) => p.name).join(', ') : d.title, Number(d.value) ? brl(Number(d.value)) : ''].filter(Boolean).join(', ');
  // A fila sai em ordem de urgência: quem espera resposta, reembolso, venda por fechar e o que ensinar.
  const fila: Acao[] = [
    ...responder.map((i): Acao => ({ chave: `r${i.c.id}`, tipo: 'responder', titulo: i.nome, texto: `${i.motivo}, há ${ha(i.desde, relogio)}: ${i.c.lastMessagePreview ?? ''}`, botao: 'Responder', para: conversaDe(i.c.id) })),
    ...pedidos.map((p): Acao => ({
      chave: `p${p.id}`, tipo: 'reembolso', titulo: `${quemPediu(p)} pediu reembolso`,
      texto: [p.product_name, p.amount ? brl(Number(p.amount)) : '', prazoDe(p), p.conversation_id ? '' : telefone(p.comprador?.buyer_phone ?? p.contacts?.phone)].filter(Boolean).join(', '),
      botao: p.conversation_id ? 'Falar' : 'Ver pedido', para: p.conversation_id ? conversaDe(p.conversation_id) : '/dashboard?aba=reembolsos',
    })),
    ...quase.map(({ d, i, etapa }): Acao => ({ chave: `v${d.id}`, tipo: 'venda', titulo: i.nome, texto: `${produto(d)}, ${etapa.toLowerCase()}, escreveu há ${ha(falou.get(i.c.id), relogio)}`, botao: 'Abrir conversa', para: conversaDe(i.c.id) })),
    ...semResposta.map((d): Acao => ({ chave: `d${d.conversation_id}`, tipo: 'ensinar', titulo: `A ${IA_NOME} não soube responder ${nomeDe(d.conversation_id)}`, texto: d.content, botao: 'Ver conversa', para: conversaDe(d.conversation_id) })),
  ];
  const doFiltro = filtro === 'tudo' ? fila : fila.filter((a) => a.tipo === filtro);
  const visiveis = todas ? doFiltro : doFiltro.slice(0, MOSTRAR);
  const conta = (t: Tipo) => fila.filter((a) => a.tipo === t).length;

  const soma = (l: Venda[]) => l.reduce((t, v) => t + Number(v.valor), 0);
  const todosOsDias = Array.from({ length: 7 }, (_, n) => diaDe(new Date(relogio - (6 - n) * DIA)));
  const porDia = todosOsDias.map((dia) => {
    const l = vendas.filter((v) => diaDe(v.won_at) === dia);
    const ia = soma(l.filter((v) => DA_IA.includes(v.grupo)));
    const pre = soma(l.filter((v) => v.grupo === 'pre_checkout'));
    return { dia, n: l.length, total: soma(l), ia, pre, fora: soma(l) - ia - pre, nIa: l.filter((v) => DA_IA.includes(v.grupo)).length };
  });
  // Dias antes da primeira venda registrada ficam de fora do gráfico.
  const primeiro = porDia.findIndex((d) => d.n);
  const dias = porDia.slice(primeiro < 0 ? 6 : Math.min(primeiro, 5));
  const hj = porDia[6];
  const ontem = porDia[5];
  const maior = Math.max(1, ...dias.map((d) => d.total));
  const rotulo = (d: string) => (d === hj.dia ? 'hoje' : `${d.slice(8)}/${d.slice(5, 7)}`);
  const etapasIa: [string, number][] = caminho ? [['Escreveram', caminho.escreveram], ['Viram o preço', caminho.receberam_valor], ['Receberam o link', caminho.receberam_link], ['Compraram', caminho.compraram]] : [];

  return (
    <div className="pg">
      {titulo}
      <div className="hj-num">
        <Link className="box" to="/dashboard?period=today"><span className="res-rot">Vendas hoje</span><b>{brl(hj.total)}</b><span>{`${hj.n} ${hj.n === 1 ? 'venda' : 'vendas'}`}</span>{contraOntem(hj.total, ontem.total)}</Link>
        <Link className="box" to="/dashboard?period=today"><span className="res-rot">{`Vendas com a ${IA_NOME} hoje`}</span><b>{brl(hj.ia)}</b><span>{`${hj.nIa} ${hj.nIa === 1 ? 'venda' : 'vendas'}`}</span>{contraOntem(hj.ia, ontem.ia)}</Link>
        <Link className="box" to="/funil"><span className="res-rot">Quase comprando</span><b>{`${quase.length} ${quase.length === 1 ? 'pessoa' : 'pessoas'}`}</b><span className="res-rot">nas etapas finais, escreveram em 3 dias</span></Link>
      </div>

      <div className="hj-grade">
        <section className="box" aria-label="O que fazer agora">
          <h2>O que fazer agora</h2>
          <div className="chips">
            <button className="chip" aria-pressed={filtro === 'tudo'} onClick={() => { setFiltro('tudo'); setTodas(false); }}>{`Tudo ${fila.length}`}</button>
            {(Object.keys(TIPOS) as Tipo[]).filter(conta).map((t) => (
              <button key={t} className="chip" aria-pressed={filtro === t} onClick={() => { setFiltro(t); setTodas(false); }}>{`${TIPOS[t][0]} ${conta(t)}`}</button>
            ))}
          </div>
          {visiveis.map((a) => (
            <Link className={`hj-li ${TIPOS[a.tipo][1]}`} key={a.chave} to={a.para}>
              <i className="dot" role="img" aria-label={TIPOS[a.tipo][0]} />
              <div><b>{a.titulo}</b><p>{a.texto}</p></div>
              <span className="btn">{a.botao}</span>
            </Link>
          ))}
          {!doFiltro.length ? <Vazio>Nada pendente por aqui.</Vazio> : null}
          {doFiltro.length > MOSTRAR ? <button className="hj-mais" onClick={() => setTodas(!todas)}>{todas ? 'Mostrar menos' : `Ver os outros ${doFiltro.length - MOSTRAR}`}</button> : null}
        </section>

        <div className="stack">
          <section className="box" aria-label="Valor vendido por dia">
            <h2>Valor vendido por dia</h2>
            <div className="hj-barras">
              {dias.map((d) => (
                <div key={d.dia} title={`${rotulo(d.dia)}: ${d.n} vendas, ${brl(d.total)}`}>
                  <small>{d.total ? reais(d.total) : ''}</small>
                  <span style={{ height: `${(d.total / maior) * 100}%` }}>
                    <i className="semp" style={{ flexGrow: d.fora }} /><i className="pre" style={{ flexGrow: d.pre }} /><i className="ia" style={{ flexGrow: d.ia }} />
                  </span>
                  <small>{rotulo(d.dia)}</small>
                </div>
              ))}
            </div>
            <p className="hj-leg"><span><i className="ia" />{IA_NOME}</span><span><i className="pre" />Pré-checkout</span><span><i className="semp" />Sem a plataforma</span></p>
          </section>
          {caminho && caminho.escreveram ? (
            <section className="box" aria-label={`Conversas com a ${IA_NOME}`}>
              <h2>{`Conversas com a ${IA_NOME}, 7 dias`}</h2>
              {etapasIa.map(([nome, n]) => (
                <div className="hj-etapa" key={nome}><span>{nome}</span><b>{n}</b><i style={{ width: `${(n / caminho.escreveram) * 100}%` }} /></div>
              ))}
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
