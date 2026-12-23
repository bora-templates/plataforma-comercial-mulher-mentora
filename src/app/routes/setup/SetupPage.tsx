import { useEffect, useRef, useState } from 'react';
import { Check, ExternalLink, X } from 'lucide-react';
import { setupConfig } from '../../../../setup.config';
import { setSupabaseCredentials } from '@/lib/supabase';
import { CampoSenha, Fora, Girando } from '@/novo/Fora';

// O navegador conduz a instalação: uma chamada curta por vez para
// worker/setup.ts. O token do Supabase fica só na memória desta aba.

type Conta = {
  organizacoes: { id: string; nome: string }[];
  projetos: { ref: string; nome: string; ativo: boolean }[];
};
type Passo = 'projeto' | 'banco' | 'funcoes' | 'conta';
type Resposta = { ok: boolean; mensagem?: string; tentarDeNovo?: boolean };

const NOVO = 'novo';
const TOKENS = 'https://supabase.com/dashboard/account/tokens';
const PASSOS: { id: Passo; nome: string }[] = [
  { id: 'projeto', nome: 'Preparar o projeto no Supabase' },
  { id: 'banco', nome: 'Criar o banco de dados' },
  { id: 'funcoes', nome: 'Publicar as funções' },
  { id: 'conta', nome: 'Criar o seu acesso' },
];
const ESPERAS = [3, 5, 10, 20, 30, 30];
const espera = (s: number) => new Promise((r) => setTimeout(r, s * 1000));

async function chamar<T>(rota: string, corpo: Record<string, unknown>): Promise<T> {
  for (let vez = 0; ; vez++) {
    let r: (Resposta & T) | null = null;
    try {
      const res = await fetch(`/api/setup/${rota}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(corpo),
      });
      r = (await res.json()) as Resposta & T;
    } catch { /* sem internet ou resposta cortada: tenta de novo abaixo */ }
    if (r?.ok) return r;
    // Criar o projeto não se repete sozinho, para nunca nascerem dois.
    const podeRepetir = rota !== 'criar' && (r === null || r.tentarDeNovo);
    if (!podeRepetir || vez >= ESPERAS.length) {
      throw new Error(r?.mensagem ?? 'A conexão caiu. Confira a internet e tente de novo.');
    }
    await espera(ESPERAS[vez]);
  }
}

export default function SetupPage() {
  const [token, setToken] = useState('');
  const [conta, setConta] = useState<Conta | null>(null);
  const [lendo, setLendo] = useState(false);
  const [erroToken, setErroToken] = useState('');
  const [alvo, setAlvo] = useState(NOVO);
  const [organizacao, setOrganizacao] = useState('');
  const [email, setEmail] = useState('');
  const [senha, setSenha] = useState('');

  const [fase, setFase] = useState<'dados' | 'instalando' | 'pronta'>('dados');
  const [passo, setPasso] = useState<Passo>('projeto');
  const [detalhe, setDetalhe] = useState('');
  const [fracao, setFracao] = useState(0);
  const [erro, setErro] = useState('');
  // Projeto já criado nesta aba: tentar de novo continua nele.
  const criado = useRef<string | null>(null);

  useEffect(() => {
    const t = token.trim();
    setConta(null);
    setErroToken('');
    if (!t) return;
    if (!/^sbp_\S{20,}$/.test(t)) {
      setErroToken('O token começa com sbp_. Copie ele inteiro.');
      return;
    }
    let vale = true;
    const id = setTimeout(async () => {
      setLendo(true);
      try {
        const c = await chamar<Conta>('projetos', { token: t });
        if (!vale) return;
        setConta(c);
        setOrganizacao(c.organizacoes[0]?.id ?? '');
        if (!c.organizacoes.length) setErroToken('Essa conta do Supabase ainda não tem uma organização. Crie uma no painel e cole o token de novo.');
      } catch (e) {
        if (vale) setErroToken(e instanceof Error ? e.message : 'Não consegui conferir o token.');
      } finally {
        if (vale) setLendo(false);
      }
    }, 500);
    return () => { vale = false; clearTimeout(id); setLendo(false); };
  }, [token]);

  useEffect(() => {
    if (fase !== 'instalando' || erro) return;
    const segura = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', segura);
    return () => window.removeEventListener('beforeunload', segura);
  }, [fase, erro]);

  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const senhaOk = /^(?=.*[A-Za-z])(?=.*\d).{8,}$/.test(senha);
  const podeInstalar = Boolean(conta?.organizacoes.length) && emailOk && senhaOk;

  async function instalar() {
    const t = token.trim();
    setFase('instalando');
    setErro('');
    const andar = (p: Passo, f: number, d = '') => { setPasso(p); setFracao(f); setDetalhe(d); };
    try {
      let ref = alvo;
      if (alvo === NOVO) {
        andar('projeto', 0.02, 'Criando o projeto');
        criado.current ??= (await chamar<{ ref: string }>('criar', { token: t, organizacao })).ref;
        ref = criado.current;
      }
      andar('projeto', 0.04, 'Esperando o Supabase ligar o banco. Costuma levar alguns minutos');
      let funcoes: string[] = [];
      for (let vez = 0; ; vez++) {
        const r = await chamar<{ aguardar: boolean; funcoes?: string[] }>('iniciar', { token: t, ref });
        if (!r.aguardar) { funcoes = r.funcoes ?? []; break; }
        if (vez > 90) throw new Error('O Supabase está demorando para ligar o projeto. Espere alguns minutos e tente de novo.');
        await espera(5);
      }
      andar('banco', 0.1);
      for (;;) {
        const b = await chamar<{ feitas: number; total: number }>('banco', { token: t });
        andar('banco', 0.1 + 0.5 * (b.feitas / b.total), `${b.feitas} de ${b.total}`);
        if (b.feitas >= b.total) break;
      }
      for (const [i, nome] of funcoes.entries()) {
        andar('funcoes', 0.6 + 0.35 * (i / funcoes.length), `${i + 1} de ${funcoes.length}`);
        await chamar('funcao', { token: t, nome });
      }
      andar('conta', 0.96);
      const fim = await chamar<{ url: string; chave: string }>('concluir', { token: t, email: email.trim(), senha });
      setFracao(1);
      setToken('');
      setSenha('');
      setSupabaseCredentials({ url: fim.url, anonKey: fim.chave });
      setFase('pronta');
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'A instalação parou.');
    }
  }

  const atual = PASSOS.findIndex((p) => p.id === passo);

  if (fase === 'pronta') {
    return (
      <Fora largo titulo="A plataforma está no ar" texto={`Entre com ${email.trim()} e a senha que você criou. Lá dentro, conecte a chave da IA e o WhatsApp.`}>
        <button type="button" className="btn p" onClick={() => window.location.assign('/auth/login')}>Entrar na plataforma</button>
        <p className="hint">
          O token do Supabase não é mais necessário. <a className="ln" href={TOKENS} target="_blank" rel="noreferrer">Apague ele no painel</a>
        </p>
      </Fora>
    );
  }

  if (fase === 'instalando') {
    return (
      <Fora
        largo titulo={erro ? 'A instalação parou' : 'Instalando'}
        texto={erro ? 'O que já foi feito está salvo. Ao tentar de novo, ela continua daqui.' : 'Deixe esta aba aberta até terminar.'}
      >
        <div
          className="prog" role="progressbar" aria-label="Progresso da instalação"
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fracao * 100)}
        >
          <i style={{ width: `${fracao * 100}%` }} />
        </div>
        <ol aria-live="polite">
          {PASSOS.map((p, i) => (
            <li key={p.id} className={i > atual ? 'dep' : ''}>
              {i < atual ? <i className="ok"><Check /></i>
                : i > atual ? <i className="es" />
                : erro ? <i className="no"><X /></i>
                : <i className="ag"><Girando /></i>}
              <span>{p.nome}{i === atual && detalhe && !erro ? <small>{detalhe}</small> : null}</span>
            </li>
          ))}
        </ol>
        {erro ? (
          <>
            <p role="alert" className="parou">{erro}</p>
            <button type="button" className="btn p" onClick={() => void instalar()}>Tentar de novo</button>
            <button type="button" className="btn todo" onClick={() => setFase('dados')}>Voltar e mudar os dados</button>
          </>
        ) : null}
      </Fora>
    );
  }

  return (
    <Fora largo titulo={`Instalar a ${setupConfig.toolName}`} texto="Você cola um token do Supabase, escolhe o seu acesso, e a instalação faz o resto.">
      <form onSubmit={(e) => { e.preventDefault(); if (podeInstalar) void instalar(); }}>
        <div className="f">
          <div className="cab">
            <label htmlFor="token">Token do Supabase</label>
            <a className="ln" href={TOKENS} target="_blank" rel="noreferrer">Criar o token<ExternalLink /></a>
          </div>
          <input
            id="token" className="in" type="password" autoComplete="off" spellCheck={false} placeholder="sbp_..."
            value={token} onChange={(e) => setToken(e.target.value)}
          />
          {erroToken ? <span role="alert" className="ruim">{erroToken}</span>
            : lendo ? <small className="hint">Conferindo o token</small>
            : conta ? <span className="bom">Token aceito</span>
            : <small className="hint">Ele é usado só agora e não fica guardado.</small>}
        </div>
        {conta?.organizacoes.length && conta.projetos.length ? (
          <label className="f">Onde instalar
            <select id="alvo" className="in" value={alvo} onChange={(e) => setAlvo(e.target.value)}>
              <option value={NOVO}>Criar um projeto novo (recomendado)</option>
              {conta.projetos.filter((p) => p.ativo).map((p) => <option key={p.ref} value={p.ref}>{p.nome}</option>)}
            </select>
            {alvo === NOVO ? null : <small>Só funciona em projeto vazio.</small>}
          </label>
        ) : null}
        {conta && alvo === NOVO && conta.organizacoes.length > 1 ? (
          <label className="f">Organização do Supabase
            <select className="in" value={organizacao} onChange={(e) => setOrganizacao(e.target.value)}>
              {conta.organizacoes.map((o) => <option key={o.id} value={o.id}>{o.nome}</option>)}
            </select>
          </label>
        ) : null}
        <label className="f">Seu e-mail de acesso
          <input
            id="email" className="in" type="email" autoComplete="email" placeholder="voce@suaempresa.com.br"
            value={email} onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <div className="f">
          <label htmlFor="senha">Crie uma senha</label>
          <CampoSenha id="senha" autoComplete="new-password" value={senha} onChange={(e) => setSenha(e.target.value)} />
          <small className="hint">8 caracteres ou mais, com letra e número.</small>
        </div>
        <button type="submit" className="btn p" disabled={!podeInstalar}>Instalar</button>
      </form>
    </Fora>
  );
}
