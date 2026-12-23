import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';

const botao: CSSProperties = {
  padding: '8px 14px', borderRadius: 8, background: 'rgba(255,255,255,.14)', color: '#fff', fontSize: 14, fontWeight: 600, textDecoration: 'none',
};

// Imagem da conversa que abre em tela cheia. Um clique na imagem aberta alterna
// entre caber na tela e tamanho ampliado, para ler print de celular.
export function ImagemAmpliavel({ src, alt }: { src: string; alt: string }) {
  const [aberta, setAberta] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setAberta(true)} aria-label="Aumentar a imagem" style={{ display: 'block', cursor: 'zoom-in', padding: 0 }}>
        <img src={src} alt={alt} className="max-h-64 rounded-lg" loading="lazy" />
      </button>
      {aberta ? <TelaCheia src={src} alt={alt} onFecha={() => setAberta(false)} /> : null}
    </>
  );
}

function TelaCheia({ src, alt, onFecha }: { src: string; alt: string; onFecha: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [grande, setGrande] = useState(false);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  return createPortal(
    <dialog
      ref={ref} aria-label="Imagem ampliada"
      onCancel={(e) => { e.preventDefault(); onFecha(); }}
      style={{ position: 'fixed', inset: 0, width: '100vw', height: '100dvh', maxWidth: 'none', maxHeight: 'none', margin: 0, padding: 0, border: 0, borderRadius: 0, background: 'rgba(10,10,14,.93)', display: 'flex', flexDirection: 'column' }}
    >
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: 12 }}>
        <button type="button" style={botao} onClick={() => setGrande((g) => !g)}>{grande ? 'Caber na tela' : 'Ampliar mais'}</button>
        <a style={botao} href={src} target="_blank" rel="noopener noreferrer">Abrir em outra aba</a>
        <button type="button" style={botao} onClick={onFecha}>Fechar</button>
      </div>
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'grid', placeItems: 'safe center', padding: '0 12px 12px' }} onClick={(e) => { if (e.target === e.currentTarget) onFecha(); }}>
        <img
          src={src} alt={alt} onClick={() => setGrande((g) => !g)}
          style={grande
            ? { width: 'min(1400px, 180vw)', maxWidth: 'none', maxHeight: 'none', height: 'auto', borderRadius: 0, cursor: 'zoom-out' }
            : { maxWidth: '100%', maxHeight: 'calc(100dvh - 76px)', height: 'calc(100dvh - 76px)', objectFit: 'contain', borderRadius: 0, cursor: 'zoom-in' }}
        />
      </div>
    </dialog>,
    document.body,
  );
}
