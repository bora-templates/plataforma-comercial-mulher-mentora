import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { AddToPipelineModal } from '@/components/funil/AddToPipelineModal';
import { CustomFieldsEditor } from '@/components/inbox/CustomFieldsEditor';
import { ProximaAcao } from '@/components/crm/ProximaAcao';
import { useAppUser } from '@/app/providers/AppUserProvider';
import { useContactChannelLinks } from '@/hooks/useContactChannelLinks';
import { getSupabase } from '@/lib/supabase';
import { CONTACT_SOURCE_LABEL, getDealOrigin, type Deal, type Stage } from '@/types/crm';
import { useConversasNovas, type Item } from './conversas-dados';
import { Antigo } from './PaginaAntiga';
import { brl, Campo, Etiqueta, Foto, Janela, Menu, Tag } from './ui';

export const MOTIVOS = ['Achou caro', 'Sem dinheiro agora', 'Escolheu outra opção', 'Parou de responder', 'Já tinha comprado', 'Outro motivo'];

type Compra = { event_id: string; product_name: string | null; amount: number | null; occurred_at: string; event: string };
type Negocio = Deal & { produto: string | null };

// Move o card e registra quem moveu, com a mesma regra do arrastar no funil.
export async function moverNegocio(d: Pick<Deal, 'id' | 'stage_id'>, etapa: Stage, motivo?: string) {
  const s = getSupabase();
  const patch = etapa.is_won
    ? { status: 'won', temperature: 'Morno', lead_type: 'Cliente' }
    : etapa.is_lost
      ? { status: 'lost', temperature: 'Frio', lead_type: 'Lead', lost_reason: motivo ?? null }
      : { status: 'open' };
  const { error } = await s.from('deals').update({ ...patch, stage_id: etapa.id }).eq('id', d.id);
  if (error) throw new Error(error.message);
  if (d.stage_id !== etapa.id) {
    const { data } = await s.auth.getUser();
    await s.from('lead_stage_history').insert({ deal_id: d.id, from_stage_id: d.stage_id, to_stage_id: etapa.id, moved_by: 'humano', actor_id: data?.user?.id ?? null });
  }
}

export function NaoFechou({ nome, onFecha, onConfirma }: { nome: string; onFecha: () => void; onConfirma: (motivo: string) => void }) {
  const [m, setM] = useState(MOTIVOS[0]);
  const [outro, setOutro] = useState('');
  return (
    <Janela titulo={`Por que ${nome} não fechou?`} onFecha={onFecha}
      pe={<><button className="btn" onClick={onFecha}>Cancelar</button><button className="btn p" onClick={() => onConfirma(m === 'Outro motivo' && outro.trim() ? outro.trim() : m)}>Confirmar</button></>}>
      {MOTIVOS.map((x) => <label className="opt" key={x}><input type="radio" name="motivo" checked={m === x} onChange={() => setM(x)} /><span>{x}</span></label>)}
      {m === 'Outro motivo' ? <input className="in" autoFocus value={outro} onChange={(e) => setOutro(e.target.value)} placeholder="Qual foi o motivo?" aria-label="Qual foi o motivo" /> : null}
    </Janela>
  );
}

export function FichaLateral({ item }: { item: Item }) {
  const { c } = item;
  const contato = c.contact;
  const id = c.contact_id;
  const { role } = useAppUser();
  const { tags, reload, mudar } = useConversasNovas();
  const [negocios, setNegocios] = useState<Negocio[]>([]);
  const [etapas, setEtapas] = useState<Stage[]>([]);
  const [compras, setCompras] = useState<Compra[]>([]);
  const [origem, setOrigem] = useState<string | null>(null);
  const [minhas, setMinhas] = useState<string[]>(c.tagIds);
  const [nota, setNota] = useState(c.pinned_note ?? '');
  const [janela, setJanela] = useState<null | 'nao' | 'novo' | 'unir'>(null);

  const ler = useCallback(async () => {
    const s = getSupabase();
    const [d, h, p] = await Promise.all([
      s.from('deals').select('*, deal_products(product:product_id(name))').eq('contact_id', id).is('archived_at', null).order('created_at', { ascending: false }),
      s.from('hotmart_events').select('event_id, product_name, amount, occurred_at, event').eq('contact_id', id).order('occurred_at', { ascending: false }).limit(20),
      s.from('contacts').select('source').eq('id', id).maybeSingle(),
    ]);
    const lista = ((d.data ?? []) as unknown as (Deal & { deal_products: { product: { name: string } | null }[] | null })[])
      .map((x) => ({ ...x, produto: x.deal_products?.map((y) => y.product?.name).filter(Boolean).join(', ') || null }));
    setNegocios(lista);
    setCompras((h.data ?? []) as Compra[]);
    setOrigem((p.data as { source: string | null } | null)?.source ?? null);
    const funis = [...new Set(lista.map((x) => x.pipeline_id).filter(Boolean))] as string[];
    if (funis.length) {
      const { data } = await s.from('stages').select('*').in('pipeline_id', funis).order('position');
      setEtapas((data ?? []) as Stage[]);
    }
  }, [id]);
  useEffect(() => { void ler(); }, [ler, c.last_message_at]);
  useEffect(() => { setMinhas(c.tagIds); }, [c.tagIds]);
  useEffect(() => { setNota(c.pinned_note ?? ''); /* só ao trocar de conversa */ }, [c.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const atual = negocios.find((d) => d.id === c.active_deal_id) ?? negocios.find((d) => d.status === 'open') ?? negocios[0] ?? null;
  const daqui = etapas.filter((e) => e.pipeline_id === atual?.pipeline_id);
  const outras = tags.tags.filter((t) => !minhas.includes(t.id));
  const rastreio = atual ? getDealOrigin(atual) : null;
  // Compra aprovada vale mais que o último aviso: depois dela podem chegar parcela atrasada e tentativa de outro produto.
  const ultima = compras.find((x) => /REFUND|CHARGEBACK/.test(x.event)) ?? compras.find((x) => /APPROVED|COMPLETE/.test(x.event)) ?? compras[0];
  const situacaoDaCompra = !ultima ? '' : /REFUND|CHARGEBACK/.test(ultima.event) ? 'Pediu reembolso' : /APPROVED|COMPLETE/.test(ultima.event) ? 'Comprou'
    : ultima.event === 'PURCHASE_PROTEST' ? 'Contestou' : ultima.event === 'PURCHASE_DELAYED' ? 'Parcela atrasada' : ultima.event === 'PURCHASE_OPENED' ? 'Pagamento em análise' : ultima.event === 'DISPUTE_IN_REVIEW' ? 'Compra em contestação' : 'Não concluiu';

  const mover = async (etapa: Stage | undefined, motivo?: string) => {
    if (!atual || !etapa) return;
    try {
      await moverNegocio(atual, etapa, motivo);
      toast.success(`${item.nome} foi para ${etapa.name}.`);
    } catch (e) {
      toast.error('Não deu para mover', { description: e instanceof Error ? e.message : undefined });
    }
    await ler();
  };
  const etiqueta = async (tag_id: string, poe: boolean) => {
    const t = getSupabase().from('contact_tags');
    const { error } = poe ? await t.insert({ contact_id: id, tag_id }) : await t.delete().eq('contact_id', id).eq('tag_id', tag_id);
    if (error) return void toast.error('Não deu para mudar a etiqueta', { description: error.message });
    setMinhas((m) => (poe ? [...m, tag_id] : m.filter((x) => x !== tag_id)));
    void reload();
  };

  return (
    <div className="info">
      <div className="tp">
        <Foto nome={item.nome} src={contato?.profile_pic_url} />
        <div><b>{item.nome}</b><Link className="lk hint" to={`/contacts/${id}`}>Abrir ficha completa</Link></div>
        {c.isCliente ? <Tag c="ok">Cliente</Tag> : null}
      </div>

      <details className="sec" open>
        <summary>Venda</summary>
        <div>
          {atual ? (
            <>
              {negocios.length > 1 ? (
                <Campo rotulo="Qual venda">
                  <select className="in" value={atual.id} onChange={(e) => void mudar([c.id], { active_deal_id: e.target.value }, 'Venda escolhida para esta conversa.')}>
                    {negocios.map((d) => <option key={d.id} value={d.id}>{d.produto ?? d.title}</option>)}
                  </select>
                </Campo>
              ) : null}
              <div className="kv"><span>Produto</span><span>{atual.produto ?? 'Ainda não definido'}</span></div>
              <div className="kv"><span>Valor</span><span>{brl(Number(atual.value) || 0)}</span></div>
              <Campo rotulo="Etapa do funil">
                <select className="in" value={atual.stage_id ?? ''} onChange={(e) => {
                  const x = daqui.find((s) => s.id === e.target.value);
                  if (x?.is_lost) setJanela('nao'); else void mover(x);
                }}>
                  {daqui.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </Campo>
              {atual.status === 'lost' && atual.lost_reason ? <div className="kv"><span>Motivo</span><span>{atual.lost_reason}</span></div> : null}
              {atual.status === 'open' ? (
                <div className="half">
                  <button className="btn" onClick={() => void mover(daqui.find((s) => s.is_won))}>Fechou</button>
                  <button className="btn" onClick={() => setJanela('nao')}>Não fechou</button>
                </div>
              ) : null}
              {role === 'admin' ? <Link className="lk hint" to={`/funil?deal=${atual.id}`}>Abrir no funil</Link> : null}
            </>
          ) : <p className="hint">Esta pessoa ainda não está no funil.</p>}
          <div className="kv"><span>{ultima?.event_id.startsWith('eduzz:') ? 'Eduzz' : ultima ? 'Hotmart' : 'Compras'}</span><span>{ultima
            ? `${situacaoDaCompra}: ${ultima.product_name ?? 'produto'}`
            : 'Sem compra registrada'}</span></div>
          {!atual || atual.status !== 'open' ? <button className="btn" onClick={() => setJanela('novo')}>Abrir nova venda</button> : null}
        </div>
      </details>

      <details className="sec" open>
        <summary>Próxima ação</summary>
        <div><Antigo className="sem-rotulo">
          {atual ? <ProximaAcao key={atual.id} dealId={atual.id} /> : <p className="text-sm">Abra uma venda para poder agendar.</p>}
        </Antigo></div>
      </details>

      <details className="sec" open>
        <summary>Etiquetas</summary>
        <div className="row-t">
          {minhas.map((x) => tags.tags.find((t) => t.id === x)).filter((t) => !!t).map((t) => <Etiqueta key={t.id} nome={t.name} cor={t.color} tirar={() => void etiqueta(t.id, false)} />)}
          {outras.length ? (
            <Menu rotulo="Adicionar etiqueta" className="chip" esquerda botao="Adicionar">
              {outras.map((t) => <button key={t.id} onClick={() => void etiqueta(t.id, true)}><i className="dot" style={{ background: t.color }} />{t.name}</button>)}
            </Menu>
          ) : !minhas.length ? <span className="hint">Crie etiquetas em Pessoas.</span> : null}
        </div>
      </details>

      <details className="sec" open={Boolean(c.pinned_note)}>
        <summary>Nota fixa</summary>
        <div>
          <textarea className="in s" rows={3} value={nota} onChange={(e) => setNota(e.target.value)} aria-label="Nota fixa" placeholder="Fica sempre à vista da equipe" />
          {nota.trim() !== (c.pinned_note ?? '') ? <button className="btn" onClick={() => void mudar([c.id], { pinned_note: nota.trim() || null }, 'Nota fixa salva.')}>Salvar nota</button> : null}
        </div>
      </details>

      <details className="sec">
        <summary>Dados e origem</summary>
        <div>
          <div className="kv"><span>{c.channel === 'instagram' ? 'WhatsApp' : 'Telefone'}</span><span>{item.contato || 'Não informado'}</span></div>
          <div className="kv"><span>E-mail</span><span>{contato?.email ?? 'Não informado'}</span></div>
          <div className="kv"><span>Veio por</span><span>{rastreio?.highlight ?? (origem ? CONTACT_SOURCE_LABEL[origem] ?? origem : 'Não informado')}</span></div>
          {rastreio?.campaign ? <div className="kv"><span>Campanha</span><span>{rastreio.campaign}</span></div> : null}
          <Antigo className="sem-rotulo"><CustomFieldsEditor contactId={id} customFields={contato?.custom_fields ?? {}} onSaved={() => void reload()} /></Antigo>
        </div>
      </details>

      <Canais id={id} insta={c.channel === 'instagram'} aberto={janela === 'unir'} abrir={(x) => setJanela(x ? 'unir' : null)} />

      {janela === 'nao' ? <NaoFechou nome={item.nome} onFecha={() => setJanela(null)} onConfirma={(m) => { setJanela(null); void mover(daqui.find((s) => s.is_lost), m); }} /> : null}
      {janela === 'novo' ? (
        <Antigo><AddToPipelineModal contactId={id} contactName={contato?.name} onClose={() => setJanela(null)}
          onCreated={(deal) => { void ler(); if (deal) void mudar([c.id], { active_deal_id: deal }, 'Venda aberta no funil.'); }} /></Antigo>
      ) : null}
    </div>
  );
}

function Canais({ id, insta, aberto, abrir }: { id: string; insta: boolean; aberto: boolean; abrir: (x: boolean) => void }) {
  const { links, link, unlink } = useContactChannelLinks(id);
  const [v, setV] = useState('');
  const outro = insta ? 'whatsapp' : 'instagram';
  const nome = insta ? 'WhatsApp' : 'Instagram';
  return (
    <details className="sec" open={insta}>
      <summary>{nome} da pessoa</summary>
      <div>
        {links.map((l) => (
          <div className="kv" key={l.id}><span>{l.channel === 'instagram' ? 'Instagram' : 'WhatsApp'}</span><span>{l.channel_identifier} <button className="lk hint" onClick={() => void unlink(l.id).catch((e) => toast.error(String(e.message)))}>Tirar</button></span></div>
        ))}
        {insta && !links.length ? <p className="hint">No Instagram não existe modelo aprovado. Com o WhatsApp, dá para retomar a conversa depois.</p> : null}
        <button className="btn" onClick={() => abrir(true)}>Adicionar {nome}</button>
      </div>
      {aberto ? (
        <Janela titulo={`Adicionar ${nome}`} onFecha={() => abrir(false)}
          pe={<><button className="btn" onClick={() => abrir(false)}>Cancelar</button><button className="btn p" disabled={!v.trim()} onClick={async () => {
            try {
              await link(outro, v);
              setV('');
              abrir(false);
              toast.success(`${nome} ligado a esta pessoa.`);
            } catch (e) {
              toast.error('Não deu para ligar', { description: e instanceof Error ? e.message : undefined });
            }
          }}>Salvar</button></>}>
          <Campo rotulo={insta ? 'WhatsApp da pessoa' : 'Usuário no Instagram'} dica="Fica guardado na ficha desta pessoa.">
            <input className="in" autoFocus value={v} onChange={(e) => setV(e.target.value)} placeholder={insta ? '+55 21 98888-0000' : '@usuario'} />
          </Campo>
        </Janela>
      ) : null}
    </details>
  );
}
