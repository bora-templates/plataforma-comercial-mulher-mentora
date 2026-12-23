import { Component, lazy, type ReactElement, type ReactNode } from 'react';
import { AppLayout } from '@/app/layout/AppLayout';
import { useModelo } from './modelo';

const NovoLayout = lazy(() => import('./NovoLayout'));

// Se uma tela do modelo novo quebrar, a pessoa volta ao atual com um clique e
// continua trabalhando.
export class SaidaDeEmergencia extends Component<{ children: ReactNode }, { erro: Error | null }> {
  state = { erro: null as Error | null };
  static getDerivedStateFromError(erro: Error) {
    return { erro };
  }
  componentDidCatch(erro: Error) {
    console.error('[modelo novo]', erro);
    // Depois de uma publicação nova, a página aberta pede pedaços da versão
    // anterior que não existem mais. Recarrega uma vez sozinha.
    if (/dynamically imported module|Importing a module script failed|Loading chunk|error loading dynamically/i.test(erro.message)
      && !sessionStorage.getItem('recarregou_por_versao')) {
      sessionStorage.setItem('recarregou_por_versao', '1');
      window.location.reload();
    }
  }
  render() {
    if (!this.state.erro) return this.props.children;
    const botao = { padding: '10px 16px', borderRadius: 8, border: '1px solid #71717a', fontWeight: 600 } as const;
    return (
      <div role="alert" style={{ padding: 32, display: 'grid', gap: 14, justifyItems: 'center', textAlign: 'center' }}>
        <strong>Esta tela não abriu.</strong>
        <span>Seus dados estão salvos. Recarregue a página para tentar de novo.</span>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
          <button style={botao} onClick={() => window.location.reload()}>Recarregar</button>
        </div>
      </div>
    );
  }
}

export function LayoutPorModelo() {
  return useModelo() === 'novo' ? (
    <SaidaDeEmergencia><NovoLayout /></SaidaDeEmergencia>
  ) : (
    <AppLayout />
  );
}

// A mesma rota, com a tela de cada modelo.
export function Tela({ atual, novo }: { atual: ReactElement; novo: ReactElement }) {
  return useModelo() === 'novo' ? novo : atual;
}
