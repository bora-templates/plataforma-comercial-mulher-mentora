import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { useAppUser } from '@/app/providers/AppUserProvider';
import { useAuth } from '@/app/providers/AuthProvider';
import { getSupabase } from '@/lib/supabase';
import { CampoSenha, Fora, Girando } from '@/novo/Fora';

// ----------------------------------------------------------------------------
// Invite — aceite de convite nativo do Supabase.
// ----------------------------------------------------------------------------
// O owner convida via `invite-team-member`, que devolve um link de convite
// (generateLink) e dispara o e-mail do Supabase quando o projeto tem SMTP.
// O link abre esta tela com #convite=<token>, usado só quando a pessoa clica em
// "Aceitar convite" (prévia de WhatsApp abre o link e gastaria o convite). Link
// antigo do Supabase chega com a sessão já estabelecida (detectSessionInUrl). O usuário convidado apenas define a senha (updateUser):
// o app_user com o role correto já foi criado pelo trigger handle_new_user no
// momento do convite (via invited_role).
//
// Sem token nem tabela `invites`: o convite é 100% Supabase Auth.
// ----------------------------------------------------------------------------

type Codigo = { tipo: 'invite' | 'recovery'; valor: string };
function codigoDaUrl(): Codigo | null {
  const h = new URLSearchParams(window.location.hash.slice(1));
  const convite = h.get('convite');
  const recuperar = h.get('recuperar');
  return convite ? { tipo: 'invite', valor: convite } : recuperar ? { tipo: 'recovery', valor: recuperar } : null;
}

export default function InvitePage() {
  const navigate = useNavigate();
  const { session, loading } = useAuth();
  const { refreshProfile } = useAppUser();

  const [nome, setNome] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [convite, setConvite] = useState<Codigo | null>(codigoDaUrl);
  // Trocar a senha de uma conta que já existe: não pede o nome.
  const [soSenha] = useState(() => codigoDaUrl()?.tipo === 'recovery' || new URLSearchParams(window.location.search).get('modo') === 'senha');
  const [recusado, setRecusado] = useState(false);

  const aceitar = async () => {
    if (!convite) return;
    setSubmitting(true);
    const { error } = await getSupabase().auth.verifyOtp({ token_hash: convite.valor, type: convite.tipo });
    setSubmitting(false);
    setConvite(null);
    window.history.replaceState(window.history.state, '', window.location.pathname);
    if (error) setRecusado(true);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!soSenha && nome.trim().length < 2) {
      toast.error('Escreva o seu nome.');
      return;
    }
    if (password.length < 8) {
      toast.error('A senha precisa ter pelo menos 8 caracteres.');
      return;
    }
    if (password !== confirm) {
      toast.error('As senhas não coincidem.');
      return;
    }

    setSubmitting(true);
    const supabase = getSupabase();
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      setSubmitting(false);
      toast.error('Não foi possível definir a senha', { description: error.message });
      return;
    }
    // Garante que o JWT em uso já carrega o claim de role gravado pelo trigger.
    await supabase.auth.refreshSession();
    // Sem nome, a equipe via o começo do e-mail. Se falhar, a conta vale do mesmo
    // jeito e o nome pode ser posto em Minha conta.
    const { error: erroNome } = soSenha ? { error: null } : await supabase.schema('whatsapp_hub').from('app_users')
      .update({ display_name: nome.trim() }).eq('user_id', session!.user.id);
    if (erroNome) toast.error('O nome não foi salvo. Preencha em Ajustes, Minha conta.');
    await refreshProfile();
    setSubmitting(false);
    // Se alguém estava usando a conta com a senha antiga, sai agora.
    if (soSenha) await supabase.auth.signOut({ scope: 'others' });
    toast.success(soSenha ? 'Senha trocada.' : 'Conta ativada. Bem-vindo!');
    navigate('/dashboard', { replace: true });
  };

  const jaTenho = <>Já tem conta? <Link className="ln" to="/auth/login">Entrar</Link></>;

  if (loading) {
    return <Fora titulo="Um instante" texto="Conferindo o seu link." />;
  }

  if (convite) {
    return (
      <Fora
        titulo={soSenha ? 'Crie uma senha nova' : 'Você foi convidado'}
        texto={soSenha ? 'Continue para escolher a senha nova da sua conta.' : 'Aceite o convite para pôr o seu nome e criar a senha.'}
      >
        <button type="button" className="btn p" disabled={submitting} onClick={() => void aceitar()}>
          {submitting ? <><Girando />Abrindo</> : soSenha ? 'Continuar' : 'Aceitar convite'}
        </button>
      </Fora>
    );
  }

  // Sem sessão = o link não foi aberto a partir do e-mail de convite, ou já
  // expirou / foi consumido.
  if (!session || recusado) {
    return (
      <Fora
        titulo={soSenha ? 'Este link não vale mais' : 'Este convite não vale mais'}
        texto={soSenha
          ? 'Ele já foi usado ou passou de 1 hora. Na tela de entrada, clique de novo em "Esqueci minha senha".'
          : 'Ele já foi usado ou passou de 1 hora. Peça um link novo para quem convidou você.'}
        rodape={jaTenho}
      />
    );
  }

  return (
    <Fora
      titulo={soSenha ? 'Crie uma senha nova' : 'Crie o seu acesso'}
      texto={soSenha ? 'Depois de salvar, você já entra na plataforma.' : 'Escreva seu nome e crie uma senha para entrar.'}
      rodape={jaTenho}
    >
      <form onSubmit={handleSubmit}>
        <label className="f">E-mail
          <input className="in" type="email" value={session.user.email ?? ''} readOnly disabled />
        </label>
        {soSenha ? null : <label className="f">Seu nome
          <input
            className="in" autoComplete="name" placeholder="Como a equipe vai ver você" required maxLength={60} disabled={submitting}
            value={nome} onChange={(e) => setNome(e.target.value)}
          />
        </label>}
        <div className="f">
          <label htmlFor="senha">Senha</label>
          <CampoSenha id="senha" autoComplete="new-password" required minLength={8} disabled={submitting} value={password} onChange={(e) => setPassword(e.target.value)} />
          <small className="hint">8 caracteres ou mais.</small>
        </div>
        <div className="f">
          <label htmlFor="repete">Repita a senha</label>
          <CampoSenha id="repete" autoComplete="new-password" required minLength={8} disabled={submitting} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </div>
        <button type="submit" className="btn p" disabled={submitting}>{submitting ? <><Girando />Entrando</> : soSenha ? 'Salvar e entrar' : 'Criar senha e entrar'}</button>
      </form>
    </Fora>
  );
}
