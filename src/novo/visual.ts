import { useLayoutEffect } from 'react';
import { BRAND } from '@/config/brand';
import { useCor, useTema } from './modelo';
import './novo.css';
import './pele.css';

// Cores e tema do padrão, para a plataforma inteira: telas internas, entrada,
// convite e instalação. Ficam no <html> para alcançar também avisos e menus que
// abrem fora da árvore.
export function useVisual(): void {
  const tema = useTema();
  const cor = useCor();
  useLayoutEffect(() => {
    const h = document.documentElement;
    h.dataset.modelo = 'novo';
    h.dataset.tema = tema;
    h.style.setProperty('--brand', cor ?? BRAND.color);
  }, [tema, cor]);
}
