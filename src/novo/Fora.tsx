import { useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { BRAND } from '@/config/brand';
import './fora.css';

// Moldura das telas de fora da plataforma: instalação, entrada e convite.
export function Fora({ titulo, texto, rodape, largo, children }: {
  titulo: string; texto?: ReactNode; rodape?: ReactNode; largo?: boolean; children?: ReactNode;
}) {
  return (
    <div className="nv">
      <div className="fora">
        <div className={`cx ${largo ? 'largo' : ''}`}>
          <div className="mc">
            <img className="logo" src={BRAND.mark} alt="" />
            <span>{BRAND.product}{BRAND.owner ? <small>{BRAND.owner}</small> : null}</span>
          </div>
          <main>
            <header><h1>{titulo}</h1>{texto ? <p>{texto}</p> : null}</header>
            {children}
          </main>
          {rodape ? <p className="rp">{rodape}</p> : null}
        </div>
      </div>
    </div>
  );
}

export function CampoSenha(p: InputHTMLAttributes<HTMLInputElement>) {
  const [ver, setVer] = useState(false);
  return (
    <div className="se">
      <input {...p} className="in" type={ver ? 'text' : 'password'} />
      <button type="button" onClick={() => setVer((v) => !v)} aria-label={ver ? 'Esconder a senha' : 'Mostrar a senha'}>
        {ver ? <EyeOff /> : <Eye />}
      </button>
    </div>
  );
}

export const Girando = () => <Loader2 className="gira" aria-hidden />;

export function TelaCarregando() {
  return <div className="nv"><div className="fora"><p className="rp" role="status">Carregando</p></div></div>;
}
