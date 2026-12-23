import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CredentialsBanner } from '@/components/CredentialsBanner';
import { operatorLabel } from '@/hooks/useOperators';
import { useSalesDashboard, type NameCount } from '@/hooks/useSalesDashboard';
import { hasCosts, netRevenue, useSalesCosts } from '@/hooks/useSalesCosts';
import { getSupabase } from '@/lib/supabase';
import { formatDuration, ORIGIN_CHANNEL_LABEL, periodRange, TRAFFIC_LABEL, type PeriodKey } from '@/lib/dashboard';
import { IA_NOME, useConversasNovas } from './conversas-dados';
import { PEDIDO_CAMPOS, quemPediu, prazoDe, type Pedido } from './ContatoReembolso';
import { Antigo } from './PaginaAntiga';
import { Abas, brl, Carregando, Falha, Tag, Topo } from './ui';

const PERIODOS: [PeriodKey, string][] = [['today', 'Hoje'], ['7d', '7 dias'], ['30d', '30 dias'], ['this_month', 'Este mês'], ['last_month', 'Mês passado'], ['custom', 'Escolher datas']];
const pct = (a: number, b: number) => (b ? `${(a / b * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%` : '0%');
const tempo = (ms: number | null) => (ms === null ? 'Sem dados' : ms < 60_000 ? `${Math.round(ms / 1000)} s` : formatDuration(ms).replace('.', ',').replace(',0', '').replace(/ d$/, ' dias'));

type Dim = 'campaign' | 'channel' | 'ads' | 'organicPosts' | 'traffic';
const DIMS: [Dim, string][] = [['campaign', 'Campanha'], ['channel', 'Canal'], ['ads', 'Anúncio'], ['organicPosts', 'Post'], ['traffic', 'Tipo']];

interface Conversas { started: number; bought: number; only_called: number; reply_count: number; reply_avg_ms: number | null }
interface Hotmart { since: string | null; installment_count: number; installment_value: number }
interface AteFechar { sales: number; avg_ms: number | null }
interface Fonte { grupo: 'link' | 'conversou' | 'so_recebeu' | 'equipe' | 'pre_checkout' | 'sem_ia'; origem: string; qtd: number; valor: number }
const DA_IA: Fonte['grupo'][] = ['link', 'conversou', 'so_recebeu'];
interface Venda {
  deal_id: string; won_at: string; cliente: string | null; produtos: string | null; valor: number; pagamento: string | null;
  grupo: Fonte['grupo']; origem: string; primeira_msg: string | null; toque: string | null; toque_em: string | null; respondeu_toque: boolean; pre_checkout_em: string | null;
}
const H = 3_600_000;
const FAIXAS: [string, number][] = [['Até 1 hora', H], ['De 1 a 6 horas', 6 * H], ['De 6 a 24 horas', 24 * H], ['De 1 a 3 dias', 72 * H], ['De 4 a 10 dias', 240 * H], ['Mais de 10 dias', Infinity]];
interface Funil { escreveram: number; responderam: number; receberam_valor: number; receberam_link: number; compraram: number; compraram_do_link: number }
const SEMANA = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const PARTES: [string, number, number][] = [['Do dia 1 ao 10', 1, 10], ['Do dia 11 ao 20', 11, 20], ['Do dia 21 ao 31', 21, 31]];
const noFuso = (d: Date) => { const [a, m, x] = d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }).split('-').map(Number); return new Date(Date.UTC(a, m - 1, x)); };
type Caminho = 'direta' | 'fup' | 'voltou';
const CAMINHOS: [Caminho, string, string][] = [
  ['direta', 'Compra direta', 'Teve mensagem no WhatsApp e comprou sem receber follow-up antes.'],
  ['fup', 'Depois de follow-up', 'Recebeu follow-up ou recuperação de carrinho e respondeu, ou comprou em até 24 horas.'],
  ['voltou', 'Voltou depois sozinho', 'Recebeu follow-up, não respondeu e comprou mais de 24 horas depois.'],
];
const caminho = (v: Venda): Caminho | null => {
  if (v.grupo === 'sem_ia' || v.grupo === 'pre_checkout') return null;
  if (!v.toque_em) return 'direta';
  return v.respondeu_toque || Date.parse(v.won_at) - Date.parse(v.toque_em) <= 24 * H ? 'fup' : 'voltou';
};
const dia = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
const quando = (iso: string) => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', ' às');
const ROTULO_GRUPO: Record<Fonte['grupo'], string> = { link: 'Link da IA', conversou: 'Conversou com a IA', so_recebeu: 'Recuperação ou follow-up da IA', equipe: 'Só a equipe', pre_checkout: 'Pré-checkout', sem_ia: 'Sem a plataforma' };
type Aba = 'vendas' | 'origem' | 'tempo' | 'dias' | 'reembolsos';
const ABAS: [Aba, string][] = [['vendas', 'Vendas'], ['origem', 'De onde vieram'], ['tempo', 'Follow-up e tempo'], ['dias', 'Dias que mais vendem'], ['reembolsos', 'Reembolsos']];
type Filtro = 'todas' | 'ia' | 'pre' | 'sem';
const FILTROS: [Filtro, string][] = [['todas', 'Todas'], ['ia', 'Com a IA'], ['pre', 'Pré-checkout'], ['sem', 'Sem a plataforma']];
const qtdValor = (n: number, v: number) => (n ? `${n} ${n === 1 ? 'venda' : 'vendas'}, ${brl(Number(v))}` : 'Nenhuma');

export default function Resultados() {
  const [params, setParams] = useSearchParams();
  const pedido = params.get('period') as PeriodKey | null;
  const periodo: PeriodKey = PERIODOS.some(([k]) => k === pedido) ? pedido! : '7d';
  const de = params.get('from') ?? '';
  const ate = params.get('to') ?? '';
  const range = useMemo(() => periodRange(periodo, de, ate), [periodo, de, ate]);
  const { metrics: m, loading, error, reload } = useSalesDashboard(range);
  const { costs } = useSalesCosts();
  const { operators } = useConversasNovas();
  const [dim, setDim] = useState<Dim>('campaign');
  const [conversas, setConversas] = useState<Conversas | null>(null);
  const [ateFechar, setAteFechar] = useState<AteFechar | null>(null);
  const [vendasDet, setVendasDet] = useState<Venda[] | null>(null);
  const [funil, setFunil] = useState<Funil | null>(null);
  const [reembolsos, setReembolsos] = useState<Pedido[] | null>(null);
  const [hotmart, setHotmart] = useState<Hotmart | null>(null);
  const [produtos, setCursos] = useState<[string, number][]>([]);
  const muda = (v: Record<string, string>) => setParams((p) => { const n = new URLSearchParams(p); Object.entries(v).forEach(([k, x]) => n.set(k, x)); return n; }, { replace: true });

  // Conversa é quando a pessoa escreveu. Quem só recebeu mensagem da IA aparece à parte, e números de teste ficam fora.
  useEffect(() => {
    let vale = true;
    void getSupabase().rpc('conversation_sales', { p_from: range.from.toISOString(), p_to: range.to.toISOString() })
      .then(({ data }) => { if (vale) setConversas((data as Conversas[] | null)?.[0] ?? null); });
    void getSupabase().rpc('conversation_close_time', { p_from: range.from.toISOString(), p_to: range.to.toISOString() })
      .then(({ data }) => { if (vale) setAteFechar((data as AteFechar[] | null)?.[0] ?? null); });
    void getSupabase().from('refund_requests').select(PEDIDO_CAMPOS).gte('requested_at', range.from.toISOString()).lte('requested_at', range.to.toISOString())
      .order('requested_at', { ascending: false }).limit(200)
      .then(({ data }) => { if (vale) setReembolsos((data ?? []) as unknown as Pedido[]); });
    void getSupabase().rpc('conversation_funnel', { p_from: range.from.toISOString(), p_to: range.to.toISOString() })
      .then(({ data }) => { const f = (data as Funil[] | null)?.[0]; if (vale) setFunil(f ? Object.fromEntries(Object.entries(f).map(([k, v]) => [k, Number(v)])) as unknown as Funil : null); });
    void getSupabase().rpc('sales_detail', { p_from: range.from.toISOString(), p_to: range.to.toISOString() })
      .then(({ data }) => { if (vale) setVendasDet(((data as Venda[] | null) ?? []).map((v) => ({ ...v, valor: Number(v.valor) })).sort((a, b) => b.won_at.localeCompare(a.won_at))); });
    void getSupabase().rpc('hotmart_summary', { p_from: range.from.toISOString(), p_to: range.to.toISOString() })
      .then(({ data }) => { if (vale) setHotmart((data as Hotmart[] | null)?.[0] ?? null); });
    void getSupabase().from('deals').select('deal_products(products:product_id(name))').eq('status', 'won').is('archived_at', null)
      .gte('won_at', range.from.toISOString()).lte('won_at', range.to.toISOString()).limit(1000)
      .then(({ data }) => {
        if (!vale) return;
        const n = new Map<string, number>();
        for (const d of (data ?? []) as unknown as { deal_products: { products: { name: string } | null }[] }[]) {
          const nome = d.deal_products?.map((x) => x.products?.name).filter(Boolean).join(' e ') || 'Produto não reconhecido';
          n.set(nome, (n.get(nome) ?? 0) + 1);
        }
        setCursos([...n].sort((a, b) => b[1] - a[1]));
      });
    return () => { vale = false; };
  }, [range]);

  const dono = (id: string | null) => (id ? operatorLabel(operators.find((o) => o.user_id === id)) || 'Alguém da equipe' : 'Sem responsável no card');
  const liquido = hasCosts(costs) ? netRevenue(m.won.value, m.won.count, costs) : null;
  const rotulo = (n: string) => (dim === 'channel' ? ORIGIN_CHANNEL_LABEL[n] ?? n : dim === 'traffic' ? TRAFFIC_LABEL[n] ?? n : n);
  const linhas = m.origin[dim];
  const vendas: Partial<Record<Dim, NameCount[]>> = { campaign: m.conversion.campaigns, ads: m.conversion.ads, organicPosts: m.conversion.organicPosts };
  const comVenda = vendas[dim];
  const total = linhas.reduce((s, x) => s + x.count, 0);
  const desde = hotmart?.since ? new Date(hotmart.since) : null;
  const incompleto = Boolean(desde && range.from < desde && range.to > desde);
  const temDono = m.ranking.some((r) => r.owner_id);
  const fontes: Fonte[] | null = vendasDet ? vendasDet.map((v) => ({ grupo: v.grupo, origem: v.origem, qtd: 1, valor: v.valor })) : null;
  const comConversa = (vendasDet ?? []).filter((v) => caminho(v));
  const comPrimeira = (vendasDet ?? []).filter((v) => v.primeira_msg);
  const ateComprar = (v: Venda) => Date.parse(v.won_at) - Date.parse(v.primeira_msg!);
  const faixas: [string, number][] = FAIXAS.map(([n, ate], i) => [n, comPrimeira.filter((v) => ateComprar(v) <= ate && (i === 0 || ateComprar(v) > FAIXAS[i - 1][1])).length]);
  const mesmoDia = comPrimeira.filter((v) => dia(v.primeira_msg!) === dia(v.won_at)).length;
  const posFup = comConversa.filter((v) => caminho(v) === 'fup');
  // Média de vendas por dia: as vendas de cada dia da semana (ou parte do mês) divididas por quantos desses dias o período teve.
  const dias: Date[] = [];
  // Antes da loja ligada as vendas estão incompletas: a conta começa no dia em que ela passou a avisar.
  const inicioDias = hotmart?.since && Date.parse(hotmart.since) > range.from.getTime() ? new Date(hotmart.since) : range.from;
  for (let d = noFuso(inicioDias), fim = noFuso(new Date(Math.min(range.to.getTime(), Date.now()))); d <= fim; d = new Date(d.getTime() + 86_400_000)) dias.push(d);
  const diaDa = (v: Venda) => noFuso(new Date(v.won_at));
  const media = (cabe: (d: Date) => boolean) => { const n = dias.filter(cabe).length; const q = (vendasDet ?? []).filter((v) => diaDa(v) >= noFuso(inicioDias) && cabe(diaDa(v))).length; return { n, q, m: n ? q / n : 0 }; };
  const porSemana = [1, 2, 3, 4, 5, 6, 0].map((w) => ({ nome: SEMANA[w], ...media((d) => d.getUTCDay() === w) }));
  const porParte = PARTES.map(([nome, a, b]) => ({ nome, ...media((d) => d.getUTCDate() >= a && d.getUTCDate() <= b) }));
  const somaDe = (fs: { qtd: number; valor: number }[]) => fs.reduce((a, f) => ({ qtd: a.qtd + f.qtd, valor: a.valor + f.valor }), { qtd: 0, valor: 0 });
  const totalFontes = somaDe(fontes ?? []);
  const daIaTotal = somaDe((fontes ?? []).filter((f) => DA_IA.includes(f.grupo)));

  const segmentos = ([
    ['ia', 'Com a IA', 'ok', (fontes ?? []).filter((f) => DA_IA.includes(f.grupo))],
    ['pre', 'Pelo pré-checkout', 'espera', (fontes ?? []).filter((f) => f.grupo === 'pre_checkout')],
    ['equipe', 'Só com a equipe', 'atendente', (fontes ?? []).filter((f) => f.grupo === 'equipe')],
    ['sem', 'Sem a plataforma', 'cinza', (fontes ?? []).filter((f) => f.grupo === 'sem_ia')],
  ] as [string, string, string, Fonte[]][]).map(([k, nome, cor, fs]) => ({ k, nome, cor, ...somaDe(fs) })).filter((s) => s.qtd || s.k !== 'equipe');
  const totalTopo = fontes ? totalFontes : { qtd: m.won.count, valor: m.won.value };
  const etapas: [string, number][] = funil ? [['Escreveram', funil.escreveram], ['Responderam à IA', funil.responderam], ['Viram o preço', funil.receberam_valor], ['Receberam o link', funil.receberam_link], ['Compraram', funil.compraram]] : [];
  // A passagem que mais perde gente, entre etapas com alguém na anterior.
  const perda = etapas.slice(1).map(([n, q], i) => ({ i: i + 1, de: etapas[i], para: [n, q] as [string, number], taxa: etapas[i][1] ? q / etapas[i][1] : 1 }))
    .filter((x) => x.de[1] > 0).sort((a, b) => a.taxa - b.taxa)[0];
  const fraseDaPerda = !perda || perda.taxa >= 1 ? null
    : perda.i === 4 ? `A maior perda está no pagamento: ${perda.de[1] - perda.para[1]} das ${perda.de[1]} pessoas que receberam o link ainda não pagaram.`
      : `A maior perda está entre "${perda.de[0].toLowerCase()}" e "${perda.para[0].toLowerCase()}": ${perda.de[1] - perda.para[1]} de ${perda.de[1]} pessoas não seguiram.`;
  const abaPedida = params.get('aba') as Aba | null;
  const aba: Aba = ABAS.some(([k]) => k === abaPedida) ? abaPedida! : 'vendas';
  const filtroPedido = params.get('filtro') as Filtro | null;
  const filtro: Filtro = FILTROS.some(([k]) => k === filtroPedido) ? filtroPedido! : 'todas';
  const listadas = (vendasDet ?? []).filter((v) => filtro === 'todas' || (filtro === 'ia' ? DA_IA.includes(v.grupo) : filtro === 'pre' ? v.grupo === 'pre_checkout' : !DA_IA.includes(v.grupo) && v.grupo !== 'pre_checkout'));
  const comoChegou = (v: Venda): string => {
    const depois = (iso: string | null) => (iso ? tempo(Date.parse(v.won_at) - Date.parse(iso)) : '');
    if (v.grupo === 'link') return v.primeira_msg ? `${depois(v.primeira_msg)} da primeira mensagem até pagar` : 'Pagou pelo link que a IA mandou';
    if (v.grupo === 'conversou') return v.toque_em ? `${v.toque}, comprou ${depois(v.toque_em)} depois` : `Conversou e comprou ${depois(v.primeira_msg)} depois`;
    if (v.grupo === 'so_recebeu') return `${v.toque ?? 'Mensagem da IA'} sem resposta, comprou ${depois(v.toque_em ?? v.primeira_msg)} depois`;
    if (v.grupo === 'pre_checkout') return `${v.origem}, pagou ${depois(v.pre_checkout_em)} depois do pré-checkout`;
    if (v.grupo === 'equipe') return `Conversou com a equipe, ${v.origem}`;
    return v.origem;
  };
  const corDe = (g: Fonte['grupo']) => (DA_IA.includes(g) ? 'ok' : g === 'pre_checkout' ? 'espera' : g === 'equipe' ? 'atendente' : 'cinza');
  const porOrigemTodas = [...(fontes ?? []).reduce((mp, f) => mp.set(f.origem, (mp.get(f.origem) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]);

  return (
    <div className="pg">
      <Topo titulo="Resultados" texto={`${PERIODOS.find(([k]) => k === periodo)![1]}, de ${range.from.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' })} a ${new Date(Math.min(range.to.getTime(), Date.now())).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' })}`} />
      <Antigo><CredentialsBanner /></Antigo>
      <div className="tools">
        <div className="chips">{PERIODOS.map(([k, n]) => <button key={k} className="chip" aria-pressed={periodo === k} onClick={() => muda({ period: k })}>{n}</button>)}</div>
        {periodo === 'custom' ? (
          <><input className="in auto" type="date" aria-label="De" value={de} max={ate || undefined} onChange={(e) => muda({ from: e.target.value })} /><input className="in auto" type="date" aria-label="Até" value={ate} min={de || undefined} onChange={(e) => muda({ to: e.target.value })} /></>
        ) : null}
      </div>
      {error ? <Falha texto={error} onTenta={() => void reload()} /> : null}
      {loading ? <Carregando /> : (
        <>
          {incompleto ? (
            <p className="alert cinza"><span>As vendas estão completas a partir de {desde!.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}, quando a Hotmart ou a Eduzz foi ligada. Antes disso, só aparece parte delas.</span></p>
          ) : null}

          <section className="box res-hero" aria-label="Vendas do período">
            <div className="res-top">
              <div>
                <span className="res-rot">{`Total vendido, ${totalTopo.qtd} ${totalTopo.qtd === 1 ? 'venda' : 'vendas'}`}</span>
                <b className="res-big">{brl(totalTopo.valor)}</b>
                {liquido !== null ? <span className="res-rot">{`${brl(liquido)} depois das taxas`}</span> : null}
              </div>
              {fontes ? (
                <div className="res-ia">
                  <span className="res-rot">{`Com a ${IA_NOME}`}</span>
                  <b>{brl(daIaTotal.valor)}</b>
                  <span className="res-rot">{`${daIaTotal.qtd} ${daIaTotal.qtd === 1 ? 'venda' : 'vendas'}, ${pct(daIaTotal.qtd, totalFontes.qtd)} do total`}</span>
                </div>
              ) : null}
            </div>
            {fontes && totalFontes.qtd ? (
              <>
                <div className="res-barra" role="img" aria-label={segmentos.map((s) => `${s.nome}: ${s.qtd}`).join(', ')}>
                  {segmentos.filter((s) => s.qtd).map((s) => <i key={s.k} className={s.cor} style={{ flexGrow: s.qtd }} title={`${s.nome}: ${qtdValor(s.qtd, s.valor)}`} />)}
                </div>
                <div className="res-leg">
                  {segmentos.map((s) => (
                    <button key={s.k} className={s.cor} onClick={() => muda({ aba: 'vendas', filtro: s.k === 'ia' ? 'ia' : s.k === 'pre' ? 'pre' : 'sem' })}>
                      <i aria-hidden="true" />{`${s.nome}, ${s.qtd ? `${s.qtd} por ${brl(s.valor)}` : 'nenhuma'}`}
                    </button>
                  ))}
                </div>
              </>
            ) : null}
            {hotmart?.installment_count ? <p className="hint">{`O total inclui ${qtdValor(hotmart.installment_count, hotmart.installment_value)} no boleto ou Pix parcelado, que a pessoa paga mês a mês.`}</p> : null}
          </section>

          <section className="box res-funil" aria-label={`Quem falou com a ${IA_NOME}`}>
            <div className="res-cab"><h2>{`Quem falou com a ${IA_NOME}`}</h2>
              <span className="hint">{conversas?.reply_count ? `Primeira resposta em ${tempo(conversas.reply_avg_ms)}, em média` : ''}</span></div>
            {funil && funil.escreveram ? (
              <>
                <ol className="res-etapas">
                  {etapas.map(([n, q], i) => (
                    <li key={n}>
                      {i ? <span className={`res-taxa${perda && perda.i === i && perda.taxa < 1 ? ' bad' : ''}`}>{pct(q, etapas[i - 1][1])}</span> : null}
                      <b className={i === etapas.length - 1 ? 'ok' : undefined}>{q}</b><span>{n}</span>
                    </li>
                  ))}
                </ol>
                {fraseDaPerda ? <p className="alert vez"><span>{fraseDaPerda}</span></p> : null}
              </>
            ) : <p className="hint">Ninguém escreveu no WhatsApp no período.</p>}
            {conversas?.only_called ? <p className="hint">{`Além de quem escreveu, ${conversas.only_called} ${conversas.only_called === 1 ? 'pessoa recebeu' : 'pessoas receberam'} mensagem da ${IA_NOME} e não ${conversas.only_called === 1 ? 'respondeu' : 'responderam'}.`}</p> : null}
            <div className="res-mini">
              <button onClick={() => muda({ aba: 'tempo' })}><span>Vendas depois de follow-up</span><b>{posFup.length}</b><em>{posFup.length ? `${tempo(posFup.reduce((a, v) => a + Date.parse(v.won_at) - Date.parse(v.toque_em!), 0) / posFup.length)} do toque até a compra` : 'Nenhuma no período'}</em></button>
              <button onClick={() => muda({ aba: 'tempo' })}><span>Da primeira mensagem até comprar</span><b>{tempo(ateFechar?.avg_ms ?? null)}</b><em>{ateFechar?.sales ? `Média de ${ateFechar.sales} ${ateFechar.sales === 1 ? 'venda' : 'vendas'} com conversa` : 'Nenhuma venda com conversa'}</em></button>
              <button onClick={() => muda({ aba: 'reembolsos' })}><span>Pedidos de reembolso</span><b>{reembolsos?.length ?? 0}</b><em>{reembolsos?.length ? `${reembolsos.filter((r) => r.within_guarantee).length} dentro da garantia, ${reembolsos.filter((r) => r.motivo).length} com motivo` : 'Nenhum no período'}</em></button>
            </div>
          </section>

          <section className="box res-abas">
            <Abas abas={ABAS.map(([k, n]) => [k, k === 'vendas' && vendasDet ? `${n} ${vendasDet.length}` : k === 'reembolsos' && reembolsos?.length ? `${n} ${reembolsos.length}` : n] as [Aba, string])} atual={aba} onTroca={(k) => muda({ aba: k })} />
            {aba === 'vendas' ? (
              <>
                <div className="chips">{FILTROS.map(([k, n]) => <button key={k} className="chip" aria-pressed={filtro === k} onClick={() => muda({ filtro: k })}>{n}</button>)}</div>
                {listadas.length ? (
                  <div className="tb"><table>
                    <thead><tr><th>Quando</th><th>Quem comprou</th><th className="num">Valor</th><th>Pagamento</th><th>Como chegou</th></tr></thead>
                    <tbody>{listadas.map((v) => (
                      <tr key={v.deal_id}>
                        <td>{quando(v.won_at)}</td>
                        <td><b>{v.cliente ?? 'Sem nome'}</b><br /><small className="hint">{v.produtos ?? 'Produto não reconhecido'}</small></td>
                        <td className="num">{brl(v.valor)}</td><td>{v.pagamento ?? 'Não informado'}</td>
                        <td><Tag c={corDe(v.grupo)}>{ROTULO_GRUPO[v.grupo]}</Tag><br /><small className="hint">{comoChegou(v)}</small></td>
                      </tr>
                    ))}</tbody>
                  </table></div>
                ) : <p className="hint">Nenhuma venda neste grupo no período.</p>}
              </>
            ) : null}
            {aba === 'origem' ? (
              <>
                <div className="two">
                  <Barras titulo="De onde vieram as vendas" dica="Pela marcação que a Hotmart ou a Eduzz devolve em cada compra." total={totalFontes.qtd} itens={porOrigemTodas} vazio="Nenhuma venda no período." />
                  {temDono
                    ? <Barras titulo="Quem fechou" dica="Conta o responsável de cada venda no funil." total={m.won.count} itens={m.ranking.map((r) => [dono(r.owner_id), r.count])} vazio="Nenhuma venda fechada no período." />
                    : <Barras titulo="Produtos vendidos" dica="Quantas vendas cada produto teve no período." total={m.won.count} itens={produtos} vazio="Nenhuma venda fechada no período." />}
                </div>
                <div className="pt"><h2>De onde as pessoas vêm</h2>
                  <div className="chips">{DIMS.map(([k, n]) => <button key={k} className="chip" aria-pressed={dim === k} onClick={() => setDim(k)}>{n}</button>)}</div>
                </div>
                {linhas.length ? (
                  <div className="tb"><table>
                    <thead><tr><th>{DIMS.find(([k]) => k === dim)![1]}</th><th className="num">Entraram no funil</th>{comVenda ? <th className="num">Vendas no período</th> : null}</tr></thead>
                    <tbody>{linhas.map((x) => {
                      const v = comVenda?.find((y) => y.name === x.name);
                      return <tr key={x.name}><td><b>{rotulo(x.name)}</b></td><td className="num">{x.count} ({pct(x.count, total)})</td>{comVenda ? <td className="num">{v ? `${v.count}, ${brl(v.value)}` : 0}</td> : null}</tr>;
                    })}</tbody>
                  </table></div>
                ) : <p className="hint">Ninguém com origem marcada neste período. Use os <Link className="lk" to="/campaigns?tab=utms">links de origem</Link> na bio, nos anúncios e nos posts para preencher esta tabela.</p>}
              </>
            ) : null}
            {aba === 'tempo' ? (
              <div className="two">
                <div className="box"><h2>Vendas e follow-up</h2>
                  <p className="hint">{comConversa.length
                    ? `${comConversa.length === 1 ? 'Uma venda foi' : `${comConversa.length} vendas foram`} de quem teve mensagem no WhatsApp antes de comprar, e ${posFup.length} ${posFup.length === 1 ? 'veio' : 'vieram'} depois de follow-up.`
                    : 'Nenhuma venda do período teve conversa no WhatsApp antes, então o follow-up não participou de nenhuma.'}</p>
                  {CAMINHOS.map(([k, n, d]) => { const vs = comConversa.filter((v) => caminho(v) === k); return (
                    <div className="kv" key={k}><span>{n}<br /><small className="hint">{d}</small></span><span>{qtdValor(vs.length, vs.reduce((a, v) => a + v.valor, 0))}</span></div>
                  ); })}
                </div>
                <Barras titulo="Da primeira mensagem até comprar" dica={`Conta quem falou no WhatsApp antes de comprar. ${mesmoDia} de ${comPrimeira.length} compraram no mesmo dia.`} total={comPrimeira.length} itens={comPrimeira.length ? faixas : []} vazio="Nenhuma venda do período teve mensagem no WhatsApp antes da compra." />
              </div>
            ) : null}
            {aba === 'dias' ? (
              <div className="two">
                {([['Por dia da semana', porSemana], ['Por parte do mês', porParte]] as [string, typeof porSemana][]).map(([t, xs]) => {
                  const maior = Math.max(0.001, ...xs.map((y) => y.m));
                  return (
                    <div className="box" key={t}><h2>{t}</h2>
                      <p className="hint">{`Média de vendas por dia${inicioDias > range.from ? `, desde ${inicioDias.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' })}, quando a loja passou a avisar cada venda` : ''}. Com poucos dias, um dia bom pesa bastante.`}</p>
                      {xs.map((x) => (
                        <div className="b" key={x.nome} title={`${x.q} ${x.q === 1 ? 'venda' : 'vendas'} em ${x.n} ${x.n === 1 ? 'dia' : 'dias'}`}>
                          <span>{x.nome}</span><i style={{ width: `${x.m / maior * 100}%` }} /><span>{x.n ? `${x.m.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} por dia` : 'Sem dias'}</span>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            ) : null}
            {aba === 'reembolsos' ? (
              reembolsos && reembolsos.length ? (
                <>
                  <p className="hint">{`${reembolsos.length} ${reembolsos.length === 1 ? 'pedido' : 'pedidos'} no período, ${reembolsos.filter((r) => r.within_guarantee).length} dentro dos 7 dias de garantia. A ${IA_NOME} chamou ${reembolsos.filter((r) => r.decision === 'enviar').length} e ${reembolsos.filter((r) => r.motivo).length} ${reembolsos.filter((r) => r.motivo).length === 1 ? 'disse' : 'disseram'} o motivo.`}</p>
                  <div className="tb"><table>
                    <thead><tr><th>Quando</th><th>Quem pediu</th><th className="num">Valor</th><th>Prazo</th><th>Motivo</th></tr></thead>
                    <tbody>{reembolsos.map((r) => (
                      <tr key={r.id}>
                        <td>{quando(r.requested_at)}</td><td><b>{quemPediu(r)}</b><br /><small className="hint">{r.product_name ?? 'Produto não identificado'}</small></td>
                        <td className="num">{r.amount ? brl(Number(r.amount)) : ''}</td><td>{prazoDe(r)}</td>
                        <td>{r.motivo ?? (r.decision === 'enviar' ? 'Ainda não disse' : `Não chamado. ${r.reason ?? ''}`)}</td>
                      </tr>
                    ))}</tbody>
                  </table></div>
                </>
              ) : <p className="hint">Nenhum pedido de reembolso no período.</p>
            ) : null}
          </section>

          <div className="two">
            <div className="box"><h2>O que está em aberto</h2><p className="hint">Soma das vendas abertas, pesada pela chance de cada etapa.</p>
              <div className="kv"><span>Vendas em aberto</span><span>{m.forecast.openCount}</span></div>
              <div className="kv"><span>Previsão</span><span>{brl(m.forecast.value)}</span></div>
              <div className="kv"><span>Não fecharam no período</span><span>{m.lost.count}, {brl(m.lost.value)}</span></div>
              <Link className="btn" to="/funil">Abrir o funil</Link>
            </div>
            <Barras titulo="Por que não fecharam" dica="Os motivos marcados no funil." total={m.lost.count} itens={m.lost.reasons.map((r) => [r.name, r.count])} vazio="Ninguém marcado como não fechou no período." />
          </div>
        </>
      )}
    </div>
  );
}

function Barras({ titulo, dica, itens, total, vazio }: { titulo: string; dica: string; itens: [string, number][]; total: number; vazio: string }) {
  const maior = Math.max(1, ...itens.map(([, n]) => n));
  return (
    <div className="box"><h2>{titulo}</h2><p className="hint">{itens.length ? dica : vazio}</p>
      {itens.slice(0, 8).map(([n, q]) => (
        <div className="b" key={n}><span>{n}</span><i style={{ width: `${q / maior * 100}%` }} /><span>{q} ({pct(q, total)})</span></div>
      ))}
    </div>
  );
}
