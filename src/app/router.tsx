import { lazy, Suspense, type ReactElement } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { LayoutPorModelo, Tela } from '@/novo/Escolha';
import { useSupabaseConfig } from '@/hooks/useSupabase';
import { useAuth } from './providers/AuthProvider';
import { TelaCarregando } from '@/novo/Fora';
import { useAppUser } from './providers/AppUserProvider';

// Lazy loading the page chunks keeps the initial bundle lean.
const SetupPage = lazy(() => import('./routes/setup/SetupPage'));
const LoginPage = lazy(() => import('./routes/auth/LoginPage'));
const InvitePage = lazy(() => import('./routes/invite/InvitePage'));
const DashboardPage = lazy(() => import('./routes/dashboard/DashboardPage'));
const InboxPage = lazy(() => import('./routes/inbox/InboxPage'));
const CampaignsPage = lazy(() => import('./routes/campaigns/CampaignsPage'));
const ContactsPage = lazy(() => import('./routes/contacts/ContactsPage'));
const ContactDetailPage = lazy(() => import('./routes/contacts/ContactDetailPage'));
const FunilPage = lazy(() => import('./routes/funil/FunilPage'));
// Vendas & Recompra é feature desta instalação: a versão de referência a
// removeu, mas ela é entregue como parte da plataforma. As tabelas que ela
// usa (contacts, repurchase_config, repurchase_predictions) já são
// org-scoped desde 20260810120001, então a página segue compatível.
const VendasPage = lazy(() => import('./routes/vendas/VendasPage'));
const AIAgentPage = lazy(() => import('./routes/ai-agent/AIAgentPage'));
const AutomationsPage = lazy(() => import('./routes/automations/AutomationsPage'));
const SettingsPage = lazy(() => import('./routes/settings/SettingsPage'));
const AdminPage = lazy(() => import('./routes/admin/AdminPage'));

// Telas do modelo novo (src/novo). Só são baixadas por quem usa o modelo novo.
const ConversasNova = lazy(() => import('@/novo/Conversas'));
const HojeNovo = lazy(() => import('@/novo/Hoje'));
const FunilNovo = lazy(() => import('@/novo/Funil'));
const PessoasNova = lazy(() => import('@/novo/Pessoas'));
const AtendenteNovo = lazy(() => import('@/novo/Atendente'));
const CampanhasNova = lazy(() => import('@/novo/Campanhas'));
const ResultadosNovo = lazy(() => import('@/novo/Resultados'));
const AjustesNovo = lazy(() => import('@/novo/Ajustes'));
const PaginaAntiga = lazy(() => import('@/novo/PaginaAntiga'));

function PageFallback() {
  return (
    <TelaCarregando />
  );
}

function RequireSetup({ children }: { children: ReactElement }) {
  const { configured } = useSupabaseConfig();
  const location = useLocation();
  if (!configured) {
    return <Navigate to="/setup" state={{ from: location.pathname }} replace />;
  }
  return children;
}

function RequireSession({ children }: { children: ReactElement }) {
  const { session, loading } = useAuth();
  const location = useLocation();
  if (loading) return <PageFallback />;
  if (!session) {
    return (
      <Navigate to="/auth/login" state={{ from: location.pathname }} replace />
    );
  }
  return children;
}

// Rotas restritas a admin (Dashboard, Funil): operador é levado para a Inbox.
function AdminOnly({ children }: { children: ReactElement }) {
  const { role, loading } = useAppUser();
  if (loading) return <PageFallback />;
  if (role !== 'admin') {
    return <Navigate to="/inbox" replace />;
  }
  return children;
}

// Console /admin: restrito ao super admin. Demais usuários vão pro dashboard.
function RequireSuperAdmin({ children }: { children: ReactElement }) {
  const { isSuperAdmin, loading } = useAppUser();
  if (loading) return <PageFallback />;
  if (!isSuperAdmin) {
    return <Navigate to="/dashboard" replace />;
  }
  return children;
}

function RedirectIfConfigured({ children }: { children: ReactElement }) {
  const { configured } = useSupabaseConfig();
  const { session } = useAuth();
  if (configured) {
    // Already configured → move the user forward. If they also have a
    // session, jump straight to dashboard; otherwise to login.
    return <Navigate to={session ? '/dashboard' : '/auth/login'} replace />;
  }
  return children;
}

function RedirectIfAuthenticated({ children }: { children: ReactElement }) {
  const { session, loading } = useAuth();
  if (loading) return <PageFallback />;
  if (session) {
    return <Navigate to="/" replace />;
  }
  return children;
}


// Redireciona preservando a query (?tab=channels etc.), que o <Navigate to="..."/>
// com string descarta. Usado nos atalhos /settings e /settings/credentials.
function RedirectKeepingSearch({ to }: { to: string }) {
  const location = useLocation();
  return <Navigate to={{ pathname: to, search: location.search }} replace />;
}

export function AppRouter() {
  return (
    <Suspense fallback={<PageFallback />}>
      <Routes>
        <Route
          path="/setup"
          element={
            <RedirectIfConfigured>
              <SetupPage />
            </RedirectIfConfigured>
          }
        />

        <Route
          path="/auth/login"
          element={
            <RequireSetup>
              <RedirectIfAuthenticated>
                <LoginPage />
              </RedirectIfAuthenticated>
            </RequireSetup>
          }
        />
        {/* Ninguém entra por cadastro: a equipe entra por convite. */}
        <Route path="/auth/signup" element={<Navigate to="/auth/login" replace />} />
        {/* /invite NÃO usa RedirectIfAuthenticated: o link de convite do
            Supabase estabelece uma sessão, e o convidado precisa dela aberta
            para definir a senha (updateUser) antes de seguir para o app. */}
        <Route
          path="/invite"
          element={
            <RequireSetup>
              <InvitePage />
            </RequireSetup>
          }
        />

        <Route
          element={
            <RequireSetup>
              <RequireSession>
                <LayoutPorModelo />
              </RequireSession>
            </RequireSetup>
          }
        >
          <Route index element={<Navigate to="/hoje" replace />} />
          <Route path="/hoje" element={<AdminOnly><Tela atual={<Navigate to="/dashboard" replace />} novo={<HojeNovo />} /></AdminOnly>} />
          <Route path="/dashboard" element={<AdminOnly><Tela atual={<DashboardPage />} novo={<ResultadosNovo />} /></AdminOnly>} />
          <Route path="/inbox" element={<Tela atual={<InboxPage />} novo={<ConversasNova />} />} />
          <Route path="/campaigns" element={<AdminOnly><Tela atual={<CampaignsPage />} novo={<CampanhasNova />} /></AdminOnly>} />
          {/* Templates virou aba dentro de Campanhas (Módulo 1) — preserva links salvos. */}
          <Route path="/templates" element={<Navigate to="/campaigns?tab=templates" replace />} />
          <Route path="/contacts" element={<Tela atual={<ContactsPage />} novo={<PessoasNova />} />} />
          <Route path="/contacts/:id" element={<Tela atual={<ContactDetailPage />} novo={<PaginaAntiga><ContactDetailPage /></PaginaAntiga>} />} />
          <Route path="/funil" element={<AdminOnly><Tela atual={<FunilPage />} novo={<FunilNovo />} /></AdminOnly>} />
          <Route path="/vendas" element={<AdminOnly><Tela atual={<VendasPage />} novo={<Navigate to="/contacts" replace />} /></AdminOnly>} />
          {/* /projetos (Entrega) e /educacao removidos — redirecionam pro funil */}
          <Route path="/projetos" element={<Navigate to="/funil" replace />} />
          <Route path="/educacao" element={<Navigate to="/funil" replace />} />
          <Route path="/ai-agent" element={<Tela atual={<AIAgentPage />} novo={<AtendenteNovo />} />} />
          <Route path="/automations" element={<AdminOnly><Tela atual={<AutomationsPage />} novo={<CampanhasNova aba="automaticas" />} /></AdminOnly>} />
          {/* Rotas antigas → agora abas dentro de /ai-agent */}
          <Route path="/knowledge" element={<Navigate to="/ai-agent" replace />} />
          <Route path="/follow-ups" element={<Navigate to="/automations?tab=followups" replace />} />
          <Route path="/settings" element={<RedirectKeepingSearch to="/settings/profile" />} />
          <Route path="/settings/profile" element={<Tela atual={<SettingsPage />} novo={<AjustesNovo />} />} />
          <Route path="/admin" element={<RequireSuperAdmin><Tela atual={<AdminPage />} novo={<PaginaAntiga><AdminPage /></PaginaAntiga>} /></RequireSuperAdmin>} />
          {/* Credenciais agora é aba dentro de Configurações */}
          <Route path="/settings/credentials" element={<RedirectKeepingSearch to="/settings/profile" />} />
        </Route>

        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Routes>
    </Suspense>
  );
}
