import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { useAuth } from '@/app/providers/AuthProvider';
import { CampoSenha, Fora, Girando } from '@/novo/Fora';

export default function LoginPage() {
  const navigate = useNavigate();
  const { signIn } = useAuth();
  const [email, setEmail] = useState('');
  const [senha, setSenha] = useState('');
  const [entrando, setEntrando] = useState(false);
  const [enviando, setEnviando] = useState(false);

  const entrar = async (e: FormEvent) => {
    e.preventDefault();
    setEntrando(true);
    const { error } = await signIn(email.trim(), senha);
    setEntrando(false);
    if (error) {
      toast.error('Não foi possível entrar', { description: error });
      return;
    }
    navigate('/', { replace: true });
  };

  const esqueci = async () => {
    const alvo = email.trim();
    if (!alvo) {
      toast.error('Escreva o seu e-mail primeiro.');
      return;
    }
    setEnviando(true);
    try {
      const res = await fetch('/api/recuperar-senha', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: alvo }),
      });
      const r = (await res.json()) as { ok?: boolean; message?: string };
      if (!r.ok) throw new Error(r.message);
      toast.success('Confira o seu e-mail', { description: `Se ${alvo} tiver conta aqui, o link chega em instantes. Veja também o spam.` });
    } catch (e) {
      toast.error('Não consegui enviar agora', { description: (e instanceof Error && e.message) || 'Tente de novo em instantes.' });
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Fora titulo="Entrar" texto="Use o e-mail e a senha da sua conta." rodape="Para entrar na equipe, peça um convite ao administrador.">
      <form onSubmit={entrar}>
        <label className="f">E-mail
          <input
            className="in" type="email" autoComplete="email" placeholder="voce@suaempresa.com.br" required disabled={entrando}
            value={email} onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <div className="f">
          <div className="cab">
            <label htmlFor="senha">Senha</label>
            <button type="button" className="ln" onClick={() => void esqueci()} disabled={enviando || entrando}>
              {enviando ? 'Enviando' : 'Esqueci minha senha'}
            </button>
          </div>
          <CampoSenha id="senha" autoComplete="current-password" required disabled={entrando} value={senha} onChange={(e) => setSenha(e.target.value)} />
        </div>
        <button type="submit" className="btn p" disabled={entrando}>{entrando ? <><Girando />Entrando</> : 'Entrar'}</button>
      </form>
    </Fora>
  );
}
