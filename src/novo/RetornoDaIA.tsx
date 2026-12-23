import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { useAppUser } from '@/app/providers/AppUserProvider';
import { getSupabase } from '@/lib/supabase';
import { IA_NOME } from './conversas-dados';
import { Campo, Carregando, erroDe, Falha, quando, Tag, Vazio } from './ui';

interface Config { enabled: boolean; delay_minutes: number[]; start_hour: number; end_hour: number }
interface Toque {
  id: string; conversation_id: string; step: number; decision: string; reason: string | null; content: string | null; created_at: string;
  return_mode: 'combinado' | 'duvida' | 'equipe' | 'chama' | null; return_at: string | null;
  conversations: { contacts: { name: string | null; phone: string | null } | null } | null;
}
const PADRAO: Config = { enabled: false, delay_minutes: [60, 300, 1320], start_hour: 8, end_hour: 21 };
const DECISAO: Record<string, [string, string]> = {
  enviar: ['Enviada', 'ok'], aguardar: ['Esperou', 'vez'], encerrar: ['Encerrou', 'cinza'],
  bloqueado: ['Barrada', 'bad'], erro: ['Não saiu', 'bad'], processando: ['Escrevendo', 'cinza'],
};
// O que acontece depois que a pessoa pediu tempo.
const dataHora = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const retomada = (t: Toque): string => {
  if (t.return_mode === 'chama') return 'A pessoa ficou de chamar.';
  if (!t.return_at) return '';
  return `${t.return_mode === 'duvida' ? 'Pergunta sobre a dúvida em' : 'Retoma em'} ${dataHora.format(new Date(t.return_at))}.`;
};
const horas = (n: number, ate = 23) => Array.from({ length: ate }, (_, i) => i + n);

// Follow-up escrito pela IA para quem parou de responder (função ai-follow-ups).
export function RetornoDaIA() {
  const { orgId } = useAppUser();
  const [cfg, setCfg] = useState<Config | null>(null);
  const [toques, setToques] = useState<Toque[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  const carregar = useCallback(async () => {
    setErro(null);
    const db = getSupabase();
    const [c, t] = await Promise.all([
      db.from('ai_follow_up_config').select('enabled, delay_minutes, start_hour, end_hour').maybeSingle(),
      db.from('ai_follow_ups').select('id, conversation_id, step, decision, reason, content, created_at, return_mode, return_at, conversations(contacts(name, phone))')
        .order('created_at', { ascending: false }).limit(20),
    ]);
    if (c.error || t.error) { setErro((c.error ?? t.error)!.message); return; }
    setCfg((c.data as Config | null) ?? PADRAO);
    setToques((t.data ?? []) as unknown as Toque[]);
  }, []);
  useEffect(() => { void carregar(); }, [carregar]);

  const salvar = async (novo: Config, aviso: string) => {
    setSalvando(true);
    try {
      const { error } = await getSupabase().from('ai_follow_up_config')
        .upsert({ ...novo, org_id: orgId, updated_at: new Date().toISOString() }, { onConflict: 'org_id' });
      if (error) throw error;
      setCfg(novo);
      toast.success(aviso);
    } catch (e) {
      toast.error('Não deu para salvar', { description: erroDe(e) });
    } finally {
      setSalvando(false);
    }
  };

  if (erro) return <Falha texto={erro} onTenta={() => void carregar()} />;
  if (!cfg) return <Carregando />;
  const espera = (i: number, h: number) => setCfg({ ...cfg, delay_minutes: cfg.delay_minutes.map((m, n) => (n === i ? Math.round(h * 60) : m)) });
  const valido = cfg.delay_minutes.every((m, i) => m >= 10 && m <= 1380 && (i === 0 || m > cfg.delay_minutes[i - 1])) && cfg.end_hour > cfg.start_hour;

  return (
    <div className="stack">
      <div className="box stack">
        <label className="opt">
          <input type="checkbox" role="switch" checked={cfg.enabled} disabled={salvando}
            onChange={(e) => void salvar({ ...cfg, enabled: e.target.checked }, e.target.checked ? `A ${IA_NOME} vai retomar quem parou de responder.` : 'Retorno desligado.')} />
          <span><b>{cfg.enabled ? 'Ligado' : 'Desligado'}</b><small>A {IA_NOME} lê a conversa, decide se vale mandar e escreve uma mensagem própria para aquela pessoa. Quando a pessoa responde, a contagem recomeça.</small></span>
        </label>
        <div className="tres">
          {cfg.delay_minutes.map((m, i) => (
            <Campo key={i} rotulo={`${i + 1}ª mensagem, depois de (horas)`}>
              <input className="in" type="number" min={0.5} max={23} step={0.5} value={m / 60} onChange={(e) => espera(i, Number(e.target.value))} />
            </Campo>
          ))}
        </div>
        <div className="two">
          <Campo rotulo="Enviar a partir de">
            <select className="in" value={cfg.start_hour} onChange={(e) => setCfg({ ...cfg, start_hour: Number(e.target.value) })}>{horas(0).map((h) => <option key={h} value={h}>{h}h</option>)}</select>
          </Campo>
          <Campo rotulo="Enviar até">
            <select className="in" value={cfg.end_hour} onChange={(e) => setCfg({ ...cfg, end_hour: Number(e.target.value) })}>{horas(1, 24).map((h) => <option key={h} value={h}>{h}h</option>)}</select>
          </Campo>
        </div>
        <p className="hint">Ficam de fora quem está com a equipe, quem comprou e quem recusou. Quem marca um dia é retomado naquele dia, e quem diz que vai pensar recebe uma mensagem só, no dia seguinte. Depois de 24 horas sem a pessoa escrever, a Meta só aceita modelo aprovado: ele é usado na data marcada e em uma última mensagem, cerca de 3 dias depois.</p>
        <div><button className="btn p" disabled={salvando || !valido} onClick={() => void salvar(cfg, 'Tempos salvos.')}>Salvar tempos</button></div>
      </div>
      <div className="box stack">
        <h2>Últimos retornos</h2>
        {toques.length ? toques.map((t) => {
          const [nome, cor] = DECISAO[t.decision] ?? [t.decision, 'cinza'];
          const pessoa = t.conversations?.contacts;
          return (
            <div key={t.id}>
              <div className="row-t"><b>{pessoa?.name || pessoa?.phone || 'Sem nome'}</b><Tag c={cor}>{nome}</Tag><small className="hint">{quando(t.created_at)}</small>
                <Link className="lk" to={`/inbox?fila=todas&conversation=${t.conversation_id}`}>Ver conversa</Link></div>
              <p className={t.decision === 'enviar' ? 'tx' : 'hint'}>{t.decision === 'enviar' ? t.content : [t.reason, retomada(t)].filter(Boolean).join(' ')}</p>
            </div>
          );
        }) : <Vazio>Nenhum retorno ainda.</Vazio>}
      </div>
    </div>
  );
}
