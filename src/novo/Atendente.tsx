import { useCallback, useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { AIAgentSettings, type ParteDoAgente } from '@/app/routes/settings/sections/AIAgentSettings';
import { AgentMediaSettings } from '@/app/routes/settings/sections/AgentMediaSettings';
import { BusinessHoursSettings } from '@/app/routes/settings/sections/BusinessHoursSettings';
import KnowledgePage from '@/app/routes/knowledge/KnowledgePage';
import { useAppUser } from '@/app/providers/AppUserProvider';
import { getSupabase } from '@/lib/supabase';
import { BRAND } from '@/config/brand';
import { IA_NOME, useConversasNovas } from './conversas-dados';
import { ConfiguracaoInicial } from './ConfiguracaoInicial';
import { ModelosEChaves } from './ModelosEChaves';
import { Antigo } from './PaginaAntiga';
import { CorrigirResposta, revisar, semDescricao } from './revisao';
import { Abas, Carregando, Falha, quando, Tag, Topo, Vazio } from './ui';

type Aba = 'revisar' | 'instrucoes' | 'materiais' | 'atendimento' | 'modelos';
const PARTES: Aba[] = ['instrucoes', 'atendimento'];

export default function Atendente() {
  const { role, loading } = useAppUser();
  const { ia } = useConversasNovas();
  const [aba, setAba] = useState<Aba>('revisar');
  const [versao, setVersao] = useState(0);
  if (loading) return <Carregando />;
  if (role !== 'admin') return <Navigate to="/inbox" replace />;
  const ligada = ia ? [ia.active_whatsapp && 'WhatsApp', ia.active_instagram && 'Instagram'].filter(Boolean).join(' e ') : '';
  return (
    <div className="pg">
      <Topo titulo={IA_NOME} texto={!ia ? 'Carregando' : !ia.is_active || !ligada ? 'Desligada em todos os canais' : ia.test_mode ? `Ligada só para os ${ia.test_allowlist?.length ?? 0} números do teste, no WhatsApp` : `Ligada no ${ligada}`}>
        {ia?.test_mode ? <Tag c="vez">Em teste</Tag> : null}
      </Topo>
      <p className="hint">Para quem escreve, ela se apresenta como {BRAND.agent}. Aqui dentro ela aparece como {IA_NOME}, para não se confundir com alguém da equipe.</p>
      <ConfiguracaoInicial onFeita={() => { setVersao((v) => v + 1); window.dispatchEvent(new Event('ia-mudou')); }} />
      <Abas<Aba>
        abas={[['revisar', 'Revisar respostas'], ['instrucoes', 'Instruções'], ['materiais', 'Materiais'], ['atendimento', 'Atendimento'], ['modelos', 'Modelos e chaves']]}
        atual={aba} onTroca={setAba}
      />
      {aba === 'revisar' ? <Revisar /> : null}
      {PARTES.includes(aba) ? (
        <Antigo><AIAgentSettings key={versao} parte={aba as ParteDoAgente} onTestModeChange={() => window.dispatchEvent(new Event('ia-mudou'))} /></Antigo>
      ) : null}
      {aba === 'atendimento' ? <Antigo><BusinessHoursSettings /></Antigo> : null}
      {aba === 'modelos' ? <ModelosEChaves /> : null}
      {aba === 'materiais' ? (
        <>
          <h2>O que ela consulta</h2>
          <Antigo className="sem-titulo"><KnowledgePage /></Antigo>
          <h2>O que ela pode enviar</h2>
          <Antigo><AgentMediaSettings /></Antigo>
        </>
      ) : null}
    </div>
  );
}

interface Resposta { id: string; conversation_id: string; content: string; created_at: string; pergunta: string | null; suggestion?: string | null }
type Lista = 'novas' | 'corrigir' | 'boa';

function Revisar() {
  const { itens } = useConversasNovas();
  const navigate = useNavigate();
  const [ver, setVer] = useState<Lista>('novas');
  const [lista, setLista] = useState<Resposta[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [corrige, setCorrige] = useState<Resposta | null>(null);

  const ler = useCallback(async () => {
    setErro(null);
    const s = getSupabase();
    const campos = 'id, conversation_id, content, created_at';
    type Linha = { id: string; conversation_id: string; content: string | null; created_at: string };
    type Rev = { message_id: string; rating: 'boa' | 'corrigir' | 'ajustada'; suggestion: string | null };
    const revs = await s.from('ai_message_reviews').select('message_id, rating, suggestion').order('updated_at', { ascending: false }).limit(200);
    if (revs.error) return setErro(revs.error.message);
    const porId = new Map((revs.data as Rev[]).map((r) => [r.message_id, r]));
    const doGrupo = [...porId.values()].filter((r) => r.rating === ver).map((r) => r.message_id).slice(0, 60);
    const base = s.from('messages').select(campos).eq('sender_type', 'ai').eq('content_type', 'text').order('created_at', { ascending: false });
    const r = ver === 'novas' ? await base.limit(120) : doGrupo.length ? await base.in('id', doGrupo) : { data: [] as Linha[], error: null };
    if (r.error) return setErro(r.error.message);
    const linhas = ((r.data ?? []) as Linha[]).filter((m) => m.content && (ver !== 'novas' || !porId.has(m.id))).slice(0, 40);
    const convs = [...new Set(linhas.map((m) => m.conversation_id))];
    const p = convs.length
      ? await s.from('messages').select(campos).eq('direction', 'inbound').in('conversation_id', convs).order('created_at', { ascending: false }).limit(1000)
      : { data: [] as Linha[] };
    const falas = (p.data ?? []) as Linha[];
    setLista(linhas.map((m) => ({
      ...m, content: m.content!,
      pergunta: falas.find((x) => x.conversation_id === m.conversation_id && x.created_at < m.created_at)?.content ?? null,
      suggestion: porId.get(m.id)?.suggestion,
    })));
  }, [ver]);
  useEffect(() => { setLista(null); void ler(); }, [ler]);

  const resolve = async (m: Resposta) => {
    const id = m.id;
    if (await revisar(id, ver === 'corrigir' ? 'ajustada' : 'boa', ver === 'corrigir' ? m.suggestion : null)) setLista((l) => l?.filter((x) => x.id !== id) ?? null);
  };

  return (
    <>
      <div className="tools">
        <div className="chips">
          {([['novas', 'Para revisar'], ['corrigir', 'A corrigir'], ['boa', 'Boas respostas']] as const).map(([k, n]) => (
            <button key={k} className="chip" aria-pressed={ver === k} onClick={() => setVer(k)}>{n}</button>
          ))}
        </div>
      </div>
      {erro ? <Falha texto={erro} onTenta={() => void ler()} /> : null}
      <div className="box">
        {lista === null && !erro ? <Carregando /> : null}
        {lista?.map((m) => (
          <div className="li alto" key={m.id}>
            <div>
              <small>{itens.find((i) => i.c.id === m.conversation_id)?.nome ?? 'Conversa'}, {quando(m.created_at)}{m.pergunta ? `: ${semDescricao(m.pergunta)}` : ''}</small>
              <span className="tx">{m.content}</span>
              {m.suggestion ? <div className="sug"><b>Deveria ser</b><span className="tx">{m.suggestion}</span></div> : null}
            </div>
            <div className="ac">
              <button className="btn q" onClick={() => navigate(`/inbox?conversation=${m.conversation_id}`)}>Ver conversa</button>
              {ver !== 'boa' ? <button className="btn" onClick={() => void resolve(m)}>{ver === 'corrigir' ? 'Já ajustei' : 'Boa'}</button> : null}
              <button className="btn" onClick={() => setCorrige(m)}>{ver === 'corrigir' ? 'Editar' : 'Corrigir'}</button>
            </div>
          </div>
        ))}
        {lista?.length === 0 ? <Vazio>{ver === 'novas' ? 'Nenhuma resposta nova para revisar.' : ver === 'corrigir' ? 'Nenhuma correção pendente.' : 'Nenhuma resposta marcada como boa ainda.'}</Vazio> : null}
      </div>
      {corrige ? <CorrigirResposta id={corrige.id} pergunta={corrige.pergunta} resposta={corrige.content} sugestao={corrige.suggestion} onFecha={() => setCorrige(null)} onSalvo={() => void ler()} /> : null}
    </>
  );
}
