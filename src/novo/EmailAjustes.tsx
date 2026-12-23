import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/app/providers/AuthProvider';
import { useAppUser } from '@/app/providers/AppUserProvider';
import { Campo, erroDe, Tag } from './ui';

interface Config { ligado: boolean; nome: string; email: string }

// Envio de e-mail pelo Resend: convites da equipe e recuperação de senha.
export default function EmailAjustes() {
  const { session } = useAuth();
  const { orgName } = useAppUser();
  const [config, setConfig] = useState<Config | null>(null);
  const [chave, setChave] = useState('');
  const [nome, setNome] = useState('');
  const [email, setEmail] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const token = session?.access_token;

  const pedir = async (method: string, corpo?: unknown) => {
    const res = await fetch('/api/email', {
      method,
      headers: { Authorization: `Bearer ${token ?? ''}`, ...(corpo ? { 'Content-Type': 'application/json' } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    const r = (await res.json()) as { ok?: boolean; message?: string; enviado_para?: string } & Config;
    if (!r.ok) throw new Error(r.message ?? 'Tente de novo em instantes.');
    return r;
  };

  useEffect(() => {
    if (!token) return;
    let vale = true;
    pedir('GET')
      .then((r) => { if (vale) { setConfig(r); setNome((n) => n || r.nome); setEmail((e) => e || r.email); } })
      .catch((e) => { if (vale) toast.error('Não consegui abrir esta tela', { description: erroDe(e) }); });
    return () => { vale = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Sugere o nome da empresa, que pode chegar depois da configuração.
  useEffect(() => {
    if (config && !config.ligado && orgName) setNome((n) => n || orgName);
  }, [config, orgName]);

  const salvar = async (e: FormEvent) => {
    e.preventDefault();
    setOcupado(true);
    try {
      const r = await pedir('POST', { chave, nome, email });
      setConfig({ ligado: true, nome, email });
      setChave('');
      toast.success('Envio ligado', { description: `Mandamos um e-mail de teste para ${r.enviado_para}. Se não chegar, veja o spam.` });
    } catch (err) {
      toast.error('O teste não saiu, e nada foi alterado', { description: erroDe(err) });
    } finally { setOcupado(false); }
  };
  const desligar = async () => {
    if (!window.confirm('Desligar o envio de e-mails? Os convites continuam funcionando pelo link.')) return;
    setOcupado(true);
    try {
      await pedir('DELETE');
      setConfig({ ligado: false, nome: '', email: '' });
      toast.success('Envio desligado.');
    } catch (err) { toast.error('Não consegui desligar', { description: erroDe(err) }); } finally { setOcupado(false); }
  };

  return (
    <form className="box stack" onSubmit={salvar}>
      <div>
        <h2>E-mail {config ? <Tag c={config.ligado ? 'ok' : 'cinza'}>{config.ligado ? 'Ligado' : 'Desligado'}</Tag> : null}</h2>
        <p className="hint">
          Com o envio ligado, os convites da equipe e a recuperação de senha chegam por e-mail, pelo Resend. Antes, verifique no{' '}
          <a href="https://resend.com/domains" target="_blank" rel="noreferrer" style={{ textDecoration: 'underline' }}>Resend</a> o domínio da sua empresa.
        </p>
      </div>
      <Campo rotulo="Chave do Resend">
        <input
          className="in" type="password" autoComplete="off" required={!config?.ligado} disabled={ocupado}
          placeholder={config?.ligado ? 'Chave salva. Cole outra para trocar' : 're_...'} value={chave} onChange={(e) => setChave(e.target.value)}
        />
      </Campo>
      <p className="hint"><a href="https://resend.com/api-keys" target="_blank" rel="noreferrer" style={{ textDecoration: 'underline' }}>Criar a chave</a>. A permissão de envio basta.</p>
      <Campo rotulo="Nome do remetente">
        <input className="in" required maxLength={60} disabled={ocupado} placeholder="Nome da sua empresa" value={nome} onChange={(e) => setNome(e.target.value)} />
      </Campo>
      <Campo rotulo="E-mail do remetente" dica="Precisa ser do domínio verificado no Resend.">
        <input className="in" type="email" required disabled={ocupado} placeholder="acesso@suaempresa.com.br" value={email} onChange={(e) => setEmail(e.target.value)} />
      </Campo>
      <div className="row-t">
        <button type="submit" className="btn p" disabled={ocupado || !config}>{ocupado ? 'Enviando o teste' : 'Salvar e enviar um teste'}</button>
        {config?.ligado ? <button type="button" className="btn r" disabled={ocupado} onClick={() => void desligar()}>Desligar</button> : null}
      </div>
    </form>
  );
}
