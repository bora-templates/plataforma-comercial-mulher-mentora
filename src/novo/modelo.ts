import { useSyncExternalStore } from 'react';

// ============================================================================
// Dois modelos de tela sobre os mesmos dados: 'atual' e 'novo'.
// A escolha é de cada pessoa e fica no navegador dela. Para todo mundo abrir no
// modelo novo, troque MODELO_PADRAO. Para tirar o modelo novo de vez, apague
// src/novo e devolva AppLayout e as páginas ao router.
// O link com ?modelo=novo (ou ?modelo=atual) já abre no modelo pedido.
// ============================================================================
export type Modelo = 'atual' | 'novo';
export type Tema = 'auto' | 'claro' | 'escuro';

// Desde 17/12 só o modelo novo é usado. A escolha guardada no navegador e o
// ?modelo= da URL deixaram de valer.
export const MODELO_PADRAO: Modelo = 'novo';

const CHAVE_MODELO = 'modelo_da_tela';
const CHAVE_TEMA = 'novo_tema';
const CHAVE_COR = 'novo_cor';

const ouvintes = new Set<() => void>();
const avisa = () => ouvintes.forEach((f) => f());
const assina = (f: () => void) => {
  ouvintes.add(f);
  return () => { ouvintes.delete(f); };
};

// Antes de o React montar, para valer também quando o login redireciona.
(() => {
  const pedido = new URLSearchParams(window.location.search).get('modelo');
  if (pedido === 'novo' || pedido === 'atual') localStorage.setItem(CHAVE_MODELO, pedido);
})();

const lerModelo = (): Modelo => MODELO_PADRAO;
const lerTema = (): Tema => {
  const v = localStorage.getItem(CHAVE_TEMA);
  return v === 'claro' || v === 'escuro' ? v : 'auto';
};
const lerCor = (): string | null => localStorage.getItem(CHAVE_COR);

export const useModelo = () => useSyncExternalStore(assina, lerModelo);
export const useTema = () => useSyncExternalStore(assina, lerTema);
export const useCor = () => useSyncExternalStore(assina, lerCor);

export function trocarModelo(m: Modelo) {
  localStorage.setItem(CHAVE_MODELO, m);
  // Sem isto, recarregar a página com ?modelo= na URL desfaria a escolha.
  const url = new URL(window.location.href);
  if (url.searchParams.has('modelo')) {
    url.searchParams.delete('modelo');
    window.history.replaceState(window.history.state, '', url);
  }
  avisa();
}
export function trocarTema(t: Tema) {
  localStorage.setItem(CHAVE_TEMA, t);
  avisa();
}
export function trocarCor(c: string | null) {
  if (c) localStorage.setItem(CHAVE_COR, c);
  else localStorage.removeItem(CHAVE_COR);
  avisa();
}
