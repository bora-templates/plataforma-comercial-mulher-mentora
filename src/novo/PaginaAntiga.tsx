import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { usarTextosNovos } from './textos';

// Telas e formulários que já funcionam e continuam os mesmos, com a pele nova
// (pele.css). A classe `antigo` tira o conteúdo do alcance do novo.css.
export function Antigo({ children, className = '' }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => usarTextosNovos(ref.current!), []);
  return <div ref={ref} className={`antigo ${className}`}>{children}</div>;
}

export default function PaginaAntiga({ children }: { children: ReactNode }) {
  return <div className="pg"><Antigo>{children}</Antigo></div>;
}
