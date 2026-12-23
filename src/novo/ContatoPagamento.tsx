import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { useAppUser } from '@/app/providers/AppUserProvider';
import { getSupabase } from '@/lib/supabase';
import { IA_NOME } from './conversas-dados';
import { Carregando, erroDe, Falha, quando, Tag, Vazio } from './ui';

interface Modelo { body: string; status: string }
interface Config { payment_enabled: boolean; recusado: Modelo | null; aberto: Modelo | null }
interface Contato {
  id: string; kind: 'recusado' | 'aberto'; decision: string; reason: string | null; content: string | null; created_at: string;
  conversation_id: string | null; contacts: { name: string | null; phone: string | null } | null;
}
const SITUACAO: Record<string, [string, string]> = {
  approved: ['Aprovado pela Meta', 'ok'], pending: ['Em análise na Meta', 'vez'], rejected: ['Recusado pela Meta', 'bad'], draft: ['Ainda não enviado à Meta', 'cinza'],
};

// Contato com quem abriu o pagamento da Hotmart e não concluiu (função ai-follow-ups).
export function ContatoPagamento() {
  const { orgId } = useAppUser();
  const [cfg, setCfg] = useState<Config | null>(null);
  const [contatos, setContatos] = useState<Contato[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  const carregar = useCallback(async () => {
    setErro(null);
    const db = getSupabase();
    const [c, t] = await Promise.all([
      db.from('ai_follow_up_config').select('payment_enabled, recusado:templates!payment_failed_template_id(body, status), aberto:templates!payment_open_template_id(body, status)').maybeSingle(),
      db.from('ai_payment_touches').select('id, kind, decision, reason, content, created_at, conversation_id, contacts(name, phone)')
        .order('created_at', { ascending: false }).limit(20),
    ]);
    if (c.error || t.error) { setErro((c.error ?? t.error)!.message); return; }
    setCfg((c.data as unknown as Config | null) ?? { payment_enabled: false, recusado: null, aberto: null });
    setContatos((t.data ?? []) as unknown as Contato[]);
  }, []);
  useEffect(() => { void carregar(); }, [carregar]);

  if (erro) return <Falha texto={erro} onTenta={() => void carregar()} />;
  if (!cfg) return <Carregando />;
  const pronto = cfg.recusado?.status === 'approved' || cfg.aberto?.status === 'approved';

  const trocar = async (ligado: boolean) => {
    setSalvando(true);
    try {
      const { error } = await getSupabase().from('ai_follow_up_config')
        .upsert({ org_id: orgId, payment_enabled: ligado, updated_at: new Date().toISOString() }, { onConflict: 'org_id' });
      if (error) throw error;
      setCfg({ ...cfg, payment_enabled: ligado });
      toast.success(ligado ? `A ${IA_NOME} vai chamar quem não concluiu o pagamento.` : 'Contato desligado.');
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
          <input type="checkbox" role="switch" checked={cfg.payment_enabled} disabled={salvando || (!pronto && !cfg.payment_enabled)} onChange={(e) => void trocar(e.target.checked)} />
          <span><b>{cfg.payment_enabled ? 'Ligado' : 'Desligado'}</b><small>{pronto ? 'Uma mensagem por pessoa, no máximo uma vez por semana, no mesmo horário do retorno acima.' : 'Dá para ligar quando a Meta aprovar os modelos.'}</small></span>
        </label>
        {([['Cartão recusado, 20 minutos depois', cfg.recusado], ['Abriu o pagamento e não concluiu: 1 hora depois, ou 15 minutos se deixou o WhatsApp no site', cfg.aberto]] as [string, Modelo | null][]).map(([titulo, m]) => {
          const [nome, cor] = SITUACAO[m?.status ?? ''] ?? ['Sem modelo', 'cinza'];
          return <div key={titulo}><div className="row-t"><b>{titulo}</b><Tag c={cor}>{nome}</Tag></div>{m ? <p className="tx">{m.body}</p> : null}</div>;
        })}
        <p className="hint">Ficam de fora quem já pagou, quem está com a equipe, quem voltou a escrever e quem gerou boleto ou Pix que ainda não venceu.</p>
      </div>
      <div className="box stack">
        <h2>Últimos contatos</h2>
        {contatos.length ? contatos.map((t) => (
          <div key={t.id}>
            <div className="row-t"><b>{t.contacts?.name || t.contacts?.phone || 'Sem nome'}</b>
              <Tag c={t.decision === 'enviar' ? 'ok' : t.decision === 'erro' ? 'bad' : 'cinza'}>{t.decision === 'enviar' ? 'Enviada' : t.decision === 'erro' ? 'Não saiu' : 'Enviando'}</Tag>
              <small className="hint">{quando(t.created_at)}</small>
              {t.conversation_id ? <Link className="lk" to={`/inbox?fila=todas&conversation=${t.conversation_id}`}>Ver conversa</Link> : null}</div>
            <p className={t.decision === 'erro' ? 'hint' : 'tx'}>{t.decision === 'erro' ? t.reason : t.content}</p>
          </div>
        )) : <Vazio>Nenhum contato ainda.</Vazio>}
      </div>
    </div>
  );
}
