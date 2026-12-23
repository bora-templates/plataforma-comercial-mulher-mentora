import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { FileSearch, MessageCircle, Mic } from 'lucide-react';
import { useAuth } from '@/app/providers/AuthProvider';
import { AI_PROVIDERS, currentModel, isLegacy, providerOf, type AIProvider } from '@/lib/ai-models';
import { getSupabase } from '@/lib/supabase';
import { Campo, Carregando, erroDe, Falha, Janela, Tag } from './ui';

type Chave = 'openai_api_key' | 'groq_api_key' | 'anthropic_api_key' | 'gemini_api_key';
// ok: true confere, false foi recusada, null não deu para conferir, undefined ainda conferindo.
type Estado = { exists: boolean; saved_at: string | null; ok?: boolean | null; message?: string | null };

const CHAVES: { chave: Chave; nome: string; exemplo: string; site: string; dica?: string }[] = [
  { chave: 'openai_api_key', nome: AI_PROVIDERS.openai.nome, exemplo: AI_PROVIDERS.openai.exemplo, site: AI_PROVIDERS.openai.site },
  { chave: 'groq_api_key', nome: 'Groq', exemplo: 'gsk_...', site: 'https://console.groq.com/keys', dica: 'É a Groq com Q, de console.groq.com.' },
  { chave: 'anthropic_api_key', nome: AI_PROVIDERS.claude.nome, exemplo: AI_PROVIDERS.claude.exemplo, site: AI_PROVIDERS.claude.site },
  { chave: 'gemini_api_key', nome: AI_PROVIDERS.gemini.nome, exemplo: AI_PROVIDERS.gemini.exemplo, site: AI_PROVIDERS.gemini.site },
];
const LISTA = CHAVES.map((c) => c.chave).join(',');
const dia = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) : '');
const nomeDoModelo = (m: string) => AI_PROVIDERS[providerOf(m)].modelos.find((x) => x.id === m)?.nome ?? m.toUpperCase();

function Situacao({ e }: { e: Estado }) {
  if (!e.exists) return <Tag c="cinza">Sem chave</Tag>;
  if (e.ok === undefined) return <Tag c="cinza">Conferindo</Tag>;
  if (e.ok === null) return <Tag c="cinza">Não conferida</Tag>;
  return e.ok ? <Tag c="ok">Funcionando</Tag> : <Tag c="bad">Recusada</Tag>;
}

export function ModelosEChaves() {
  const { session } = useAuth();
  const token = session?.access_token;
  const [estados, setEstados] = useState<Record<Chave, Estado> | null>(null);
  const [linha, setLinha] = useState<{ id: string; model: string } | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [aberta, setAberta] = useState<Chave | null>(null);
  const [trocando, setTrocando] = useState(false);

  const ler = useCallback(async () => {
    if (!token) return;
    setErro(null);
    const pede = async (extra = '') => {
      const r = await fetch(`/api/credentials?keys=${LISTA}${extra}`, { headers: { Authorization: `Bearer ${token}` } });
      const b = await r.json();
      if (!r.ok) throw new Error(b?.message ?? 'Tente de novo em instantes.');
      return b as Record<Chave, Estado>;
    };
    try {
      const [salvas, cfg] = await Promise.all([pede(), getSupabase().from('ai_agent_config').select('id, model').maybeSingle()]);
      if (cfg.error) throw new Error(cfg.error.message);
      setEstados(salvas);
      setLinha(cfg.data ? { id: cfg.data.id as string, model: currentModel(cfg.data.model as string | null) } : null);
      // A conferência fala com cada empresa e demora mais: a tela já aparece antes.
      const semResposta = Object.fromEntries(Object.entries(salvas).map(([k, e]) => [k, { ...e, ok: null }])) as Record<Chave, Estado>;
      setEstados(await pede('&testar=1').catch(() => semResposta));
    } catch (e) { setErro(erroDe(e)); }
  }, [token]);
  useEffect(() => { void ler(); }, [ler]);

  if (erro) return <Falha texto={erro} onTenta={() => void ler()} />;
  if (!estados) return <Carregando />;

  const responde = linha ? providerOf(linha.model) : 'openai';
  const groq = estados.groq_api_key;
  const openai = estados.openai_api_key;
  const google = estados.gemini_api_key;
  // Mesma ordem do servidor: transcribe-audio (áudios) e chooseEmbedder (materiais).
  const ouvem = ([['groq_api_key', 'Groq'], ['openai_api_key', 'OpenAI'], ['gemini_api_key', 'Google']] as [Chave, string][]).filter(([c]) => estados[c].exists);
  const busca: Chave | null = openai.exists ? 'openai_api_key' : google.exists ? 'gemini_api_key' : null;
  const usos = (c: Chave) => {
    const u = [];
    if (AI_PROVIDERS[responde].chave === c) u.push('respostas');
    const n = ouvem.findIndex(([x]) => x === c);
    if (n >= 0) u.push(n ? 'reserva dos áudios' : 'áudios');
    if (busca === c) u.push('materiais');
    if (u.length) return `Em uso: ${u.join(', ')}`;
    return { groq_api_key: 'Ouve os áudios', anthropic_api_key: 'Responde as conversas e lê imagens', openai_api_key: 'Faz tudo com uma chave só', gemini_api_key: 'Faz tudo com uma chave só' }[c];
  };
  const tarefas = [
    {
      icone: <MessageCircle />, nome: 'Responder as conversas e ler imagens',
      quem: linha ? `${AI_PROVIDERS[responde].nome}, ${nomeDoModelo(linha.model)}` : 'Nenhum modelo escolhido',
      estado: linha && isLegacy(linha.model) && estados[AI_PROVIDERS[responde].chave].ok !== false
        ? <Tag c="vez">Sai do ar em 14/01</Tag> : <Situacao e={estados[AI_PROVIDERS[responde].chave]} />,
      acao: linha ? <button className="btn" onClick={() => setTrocando(true)}>Trocar</button> : null,
    },
    {
      icone: <Mic />, nome: 'Ouvir os áudios',
      quem: !ouvem.length ? 'Precisa da chave da Groq, da OpenAI ou do Google' : `${ouvem[0][1]}${ouvem.length > 1 ? `, com reserva: ${ouvem.slice(1).map(([, n]) => n).join(' e ')}` : ''}`,
      estado: ouvem.length > 1 && estados[ouvem[0][0]].ok === false && ouvem.slice(1).some(([c]) => estados[c].ok)
        ? <Tag c="vez">Usando a reserva</Tag> : <Situacao e={ouvem.length ? estados[ouvem[0][0]] : groq} />,
    },
    {
      icone: <FileSearch />, nome: 'Buscar nos materiais',
      quem: busca === 'openai_api_key' ? 'OpenAI' : busca ? 'Google' : 'Só por palavras. Com a chave da OpenAI ou do Google, busca pelo significado',
      estado: busca ? <Situacao e={estados[busca]} /> : <Tag c="ok">Funcionando</Tag>,
    },
  ];

  return (
    <>
      <section className="box mc">
        <h2>O que cada IA faz</h2>
        {tarefas.map((t) => (
          <div className="li" key={t.nome}>
            <span className="ic" aria-hidden="true">{t.icone}</span>
            <div><b>{t.nome}</b><small>{t.quem}</small></div>
            <div className="ac">{t.estado}{t.acao}</div>
          </div>
        ))}
      </section>
      <section className="box mc">
        <h2>Chaves</h2>
        {CHAVES.map((c) => {
          const e = estados[c.chave];
          const abre = aberta === c.chave;
          return (
            <div key={c.chave} className="lc">
              <div className="li">
                <div>
                  <b>{c.nome}</b>
                  <small>{usos(c.chave)}{e.exists ? `. Salva em ${dia(e.saved_at)}` : ''}</small>
                  {e.exists && e.ok === false && e.message ? <small className="er">{e.message}</small> : null}
                </div>
                <div className="ac">
                  <Situacao e={e} />
                  <button className="btn" aria-expanded={abre} onClick={() => setAberta(abre ? null : c.chave)}>{abre ? 'Fechar' : e.exists ? 'Trocar chave' : 'Adicionar'}</button>
                </div>
              </div>
              {abre ? (
                <EditaChave
                  key={c.chave} info={c} token={token!}
                  onSalva={() => { setAberta(null); setEstados((s) => s && ({ ...s, [c.chave]: { exists: true, saved_at: new Date().toISOString(), ok: true } })); }}
                />
              ) : null}
            </div>
          );
        })}
      </section>
      {trocando && linha ? (
        <TrocaModelo linha={linha} estados={estados} onFecha={() => setTrocando(false)} onTroca={(model) => { setLinha({ ...linha, model }); setTrocando(false); }} />
      ) : null}
    </>
  );
}

function EditaChave({ info, token, onSalva }: { info: (typeof CHAVES)[number]; token: string; onSalva: () => void }) {
  const [valor, setValor] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const salva = async (ev: FormEvent) => {
    ev.preventDefault();
    if (!valor.trim()) return setErro('Cole a chave antes de salvar.');
    setSalvando(true);
    setErro(null);
    try {
      const r = await fetch('/api/credentials', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ credentials: { [info.chave]: valor.trim() } }),
      });
      const b = await r.json();
      if (!r.ok || !b.success) throw new Error(b.message ?? 'Tente de novo em instantes.');
      toast.success(`Chave da ${info.nome} salva`);
      onSalva();
    } catch (e) { setErro(erroDe(e)); setSalvando(false); }
  };
  return (
    <form className="ek" onSubmit={salva}>
      <input
        className="in" type="password" autoComplete="off" autoFocus aria-label={`Chave: ${info.nome}`} placeholder={info.exemplo}
        value={valor} disabled={salvando} aria-invalid={Boolean(erro)} onChange={(e) => { setValor(e.target.value); setErro(null); }}
      />
      <button className="btn p" disabled={salvando}>{salvando ? 'Testando' : 'Testar e salvar'}</button>
      {erro ? <small className="er" role="alert">{erro}</small> : null}
      <small>
        {info.chave === 'groq_api_key' ? `${info.dica} Com ela salva, a Groq passa a ouvir os áudios. ` : 'Salvar a chave não troca a IA que responde. '}
        <a href={info.site} target="_blank" rel="noreferrer">Criar a chave</a>
      </small>
    </form>
  );
}

function TrocaModelo({ linha, estados, onFecha, onTroca }: {
  linha: { id: string; model: string }; estados: Record<Chave, Estado>; onFecha: () => void; onTroca: (m: string) => void;
}) {
  const [model, setModel] = useState(linha.model);
  const [salvando, setSalvando] = useState(false);
  const p = providerOf(model);
  const pode = (x: AIProvider) => estados[AI_PROVIDERS[x].chave].exists && estados[AI_PROVIDERS[x].chave].ok !== false;
  const confirma = async () => {
    setSalvando(true);
    const { data, error } = await getSupabase().from('ai_agent_config').update({ model }).eq('id', linha.id).select('id');
    setSalvando(false);
    if (error || !data?.length) return void toast.error('A IA não foi trocada', { description: error?.message ?? 'Tente de novo em instantes.' });
    toast.success(`Agora quem responde é ${nomeDoModelo(model)}`);
    onTroca(model);
  };
  return (
    <Janela
      titulo="Trocar a IA que responde" onFecha={onFecha}
      pe={<><button className="btn" onClick={onFecha}>Cancelar</button>
        <button className="btn p" disabled={salvando || model === linha.model} onClick={() => void confirma()}>Trocar a IA</button></>}
    >
      <p className="hint">Hoje quem responde é {nomeDoModelo(linha.model)}. A troca vale a partir da próxima mensagem que chegar.</p>
      <fieldset className="pv">
        <legend>Empresa</legend>
        {(Object.keys(AI_PROVIDERS) as AIProvider[]).map((x) => (
          <label key={x} className={pode(x) ? '' : 'off'}>
            <input type="radio" name="empresa" checked={p === x} disabled={!pode(x)} onChange={() => setModel(providerOf(linha.model) === x ? linha.model : AI_PROVIDERS[x].padrao)} />
            <span>{AI_PROVIDERS[x].nome}{pode(x) ? null : <small>{estados[AI_PROVIDERS[x].chave].exists ? 'Chave recusada' : 'Salve a chave primeiro'}</small>}</span>
          </label>
        ))}
      </fieldset>
      <Campo rotulo="Modelo">
        <select className="in" value={model} onChange={(e) => setModel(e.target.value)}>
          {isLegacy(linha.model) && p === 'openai' ? <option value={linha.model}>{`${nomeDoModelo(linha.model)}, em uso até 14/01`}</option> : null}
          {AI_PROVIDERS[p].modelos.map((m) => <option key={m.id} value={m.id}>{m.nome}</option>)}
        </select>
      </Campo>
    </Janela>
  );
}
