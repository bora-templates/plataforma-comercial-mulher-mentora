import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { useAppUser } from '@/app/providers/AppUserProvider';
import { getSupabase } from '@/lib/supabase';
import { IA_NOME } from './conversas-dados';
import { brl, Carregando, erroDe, Falha, quando, Tag, Vazio } from './ui';

interface Modelo { body: string; status: string }
interface Config { refund_enabled: boolean; modelo: Modelo | null }
export interface Pedido {
  id: string; product_name: string | null; amount: number | null; bought_at: string | null; requested_at: string; within_guarantee: boolean | null;
  decision: string; reason: string | null; content: string | null; motivo: string | null; conversation_id: string | null;
  contacts: { name: string | null; phone: string | null } | null;
  comprador: { buyer_name: string | null; buyer_phone: string | null } | null;
}
export const PEDIDO_CAMPOS = 'id, product_name, amount, bought_at, requested_at, within_guarantee, decision, reason, content, motivo, conversation_id, contacts(name, phone), comprador:hotmart_events(buyer_name, buyer_phone)';
// Quem comprou nem sempre está na base: aí o nome e o telefone vêm do aviso da Hotmart.
export const quemPediu = (p: Pick<Pedido, 'contacts' | 'comprador'>) => p.contacts?.name || p.comprador?.buyer_name || p.contacts?.phone || p.comprador?.buyer_phone || 'Sem nome';
const SITUACAO: Record<string, [string, string]> = {
  approved: ['Aprovado pela Meta', 'ok'], pending: ['Em análise na Meta', 'vez'], rejected: ['Recusado pela Meta', 'bad'], draft: ['Ainda não enviado à Meta', 'cinza'],
};
export const prazoDe = (p: Pick<Pedido, 'bought_at' | 'requested_at' | 'within_guarantee'>) => {
  if (!p.bought_at) return 'Sem a data da compra';
  const dias = Math.floor((Date.parse(p.requested_at) - Date.parse(p.bought_at)) / 86_400_000);
  const quando = dias === 0 ? 'No dia da compra' : `${dias} ${dias === 1 ? 'dia' : 'dias'} depois da compra`;
  return `${quando}, ${p.within_guarantee ? 'dentro' : 'fora'} da garantia`;
};

// Contato com quem pede reembolso na Hotmart (função ai-follow-ups). A IA pergunta o
// motivo e passa o suporte; quem faz o reembolso é a equipe.
export function ContatoReembolso() {
  const { orgId } = useAppUser();
  const [cfg, setCfg] = useState<Config | null>(null);
  const [pedidos, setPedidos] = useState<Pedido[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  const carregar = useCallback(async () => {
    setErro(null);
    const db = getSupabase();
    const [c, t] = await Promise.all([
      db.from('ai_follow_up_config').select('refund_enabled, modelo:templates!refund_template_id(body, status)').maybeSingle(),
      db.from('refund_requests').select(PEDIDO_CAMPOS).order('requested_at', { ascending: false }).limit(20),
    ]);
    if (c.error || t.error) { setErro((c.error ?? t.error)!.message); return; }
    setCfg((c.data as unknown as Config | null) ?? { refund_enabled: false, modelo: null });
    setPedidos((t.data ?? []) as unknown as Pedido[]);
  }, []);
  useEffect(() => { void carregar(); }, [carregar]);

  if (erro) return <Falha texto={erro} onTenta={() => void carregar()} />;
  if (!cfg) return <Carregando />;
  const pronto = cfg.modelo?.status === 'approved';
  const [nome, cor] = SITUACAO[cfg.modelo?.status ?? ''] ?? ['Sem modelo', 'cinza'];

  const trocar = async (ligado: boolean) => {
    setSalvando(true);
    try {
      const { error } = await getSupabase().from('ai_follow_up_config')
        .upsert({ org_id: orgId, refund_enabled: ligado, updated_at: new Date().toISOString() }, { onConflict: 'org_id' });
      if (error) throw error;
      setCfg({ ...cfg, refund_enabled: ligado });
      toast.success(ligado ? `A ${IA_NOME} vai chamar quem pedir reembolso para entender o motivo.` : 'Contato desligado.');
    } catch (e) {
      toast.error('Não deu para salvar', { description: erroDe(e) });
    } finally {
      setSalvando(false);
    }
  };

  return (
    <div className="stack">
      <div className="box stack">
        <label className="opt">
          <input type="checkbox" role="switch" checked={cfg.refund_enabled} disabled={salvando || (!pronto && !cfg.refund_enabled)} onChange={(e) => void trocar(e.target.checked)} />
          <span><b>{cfg.refund_enabled ? 'Ligado' : 'Desligado'}</b><small>{pronto
            ? `Quando a Hotmart ou a Eduzz avisa um pedido de reembolso, a ${IA_NOME} chama a pessoa, pergunta o motivo e passa o suporte. Ela não faz o reembolso nem oferece nada em troca.`
            : 'Dá para ligar quando a Meta aprovar o modelo.'}</small></span>
        </label>
        <div><div className="row-t"><b>Mensagem para quem pediu reembolso</b><Tag c={cor}>{nome}</Tag></div>{cfg.modelo ? <p className="tx">{cfg.modelo.body}</p> : null}</div>
        <p className="hint">Ficam de fora quem está com a equipe e quem já escreveu depois do pedido. Desligado, os pedidos continuam aparecendo aqui e nos Resultados.</p>
      </div>
      <div className="box stack">
        <h2>Últimos pedidos de reembolso</h2>
        {pedidos.length ? pedidos.map((p) => (
          <div key={p.id}>
            <div className="row-t"><b>{quemPediu(p)}</b>
              <Tag c={p.within_guarantee ? 'vez' : 'cinza'}>{prazoDe(p)}</Tag>
              <small className="hint">{quando(p.requested_at)}</small>
              {p.conversation_id ? <Link className="lk" to={`/inbox?fila=todas&conversation=${p.conversation_id}`}>Ver conversa</Link> : null}</div>
            <p className="tx">{`${p.product_name ?? 'Produto não identificado'}${p.amount ? `, ${brl(Number(p.amount))}` : ''}. `}
              {p.motivo ? <b>{`Motivo: ${p.motivo}`}</b> : p.decision === 'enviar' ? `A ${IA_NOME} chamou e a pessoa ainda não disse o motivo.` : p.decision === 'erro' ? `A mensagem não saiu: ${p.reason ?? ''}` : (p.reason ?? 'Aguardando.')}</p>
          </div>
        )) : <Vazio>Nenhum pedido de reembolso ainda.</Vazio>}
      </div>
    </div>
  );
}
