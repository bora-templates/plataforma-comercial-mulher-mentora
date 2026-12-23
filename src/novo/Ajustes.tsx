import { type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AccountSettings } from '@/app/routes/settings/sections/AccountSettings';
import { ChannelsSettings } from '@/app/routes/settings/sections/ChannelsSettings';
import { EduzzSettings, HotmartSettings } from '@/app/routes/settings/sections/HotmartSettings';
import { ProductsSettings } from '@/app/routes/settings/sections/ProductsSettings';
import { TeamSettings } from '@/app/routes/settings/sections/TeamSettings';
import { useAppUser } from '@/app/providers/AppUserProvider';
import { BRAND } from '@/config/brand';
import { trocarCor, trocarTema, useCor, useTema, type Tema } from './modelo';
import EmailAjustes from './EmailAjustes';
import { Antigo } from './PaginaAntiga';
import { Topo } from './ui';

type Aba = 'account' | 'team' | 'channels' | 'products' | 'hotmart' | 'eduzz' | 'email' | 'aparencia';

export default function Ajustes() {
  const { role } = useAppUser();
  const [params, setParams] = useSearchParams();
  const areas = ([
    ['account', 'Minha conta', false, <AccountSettings />],
    ['team', 'Equipe', true, <TeamSettings />],
    ['channels', 'WhatsApp e Instagram', true, <ChannelsSettings />],
    ['products', 'Produtos e promoção', true, <ProductsSettings />],
    ['hotmart', 'Hotmart', true, <HotmartSettings key="hotmart" />],
    ['eduzz', 'Eduzz', true, <EduzzSettings key="eduzz" />],
    ['email', 'E-mail', true, null],
    ['aparencia', 'Aparência', false, null],
  ] as [Aba, string, boolean, ReactNode][]).filter(([, , admin]) => !admin || role === 'admin');
  const atual = areas.find(([k]) => k === params.get('tab')) ?? areas[0];
  return (
    <div className="pg">
      <Topo titulo="Ajustes" texto={role === 'admin' ? 'Conta, equipe, canais, produtos e vendas' : 'Sua conta e a aparência da tela'} />
      <div className="set">
        <nav aria-label="Áreas de ajuste">
          {areas.map(([k, n]) => <button key={k} aria-current={k === atual[0]} onClick={() => setParams({ tab: k }, { replace: true })}>{n}</button>)}
        </nav>
        {atual[0] === 'aparencia' ? <Aparencia /> : atual[0] === 'email' ? <EmailAjustes /> : <Antigo key={atual[0]}>{atual[3]}</Antigo>}
      </div>
    </div>
  );
}

const CORES: [string, string][] = [['Azul-marinho', '#1f2a5c'], ['Verde', '#17663f'], ['Azul', '#2050c8'], ['Roxo', '#6536b8'], ['Vinho', '#98254a']];
const TEMAS: [Tema, string, string][] = [['claro', 'Claro', 'Fundo branco'], ['escuro', 'Escuro', 'Fundo preto'], ['auto', 'Igual ao do aparelho', 'Muda junto com o computador ou o celular']];

function Aparencia() {
  const tema = useTema();
  const cor = useCor() ?? BRAND.color;
  return (
    <div className="stack">
      <div className="box stack">
        <h2>Tema</h2>
        <div className="tres">{TEMAS.map(([k, n, d]) => <label className="opt" key={k}><input type="radio" name="tema" checked={tema === k} onChange={() => trocarTema(k)} /><span><b>{n}</b><small>{d}</small></span></label>)}</div>
      </div>
      <div className="box stack">
        <div><h2>Cor principal</h2><p className="hint">Teste à vontade neste navegador. A cor escolhida com a equipe entra depois no padrão de todos.</p></div>
        <div className="row-t">{CORES.map(([n, c]) => <button key={c} className="chip" aria-pressed={cor === c} onClick={() => trocarCor(c === BRAND.color ? null : c)}><i className="dot" style={{ background: c }} />{n}</button>)}</div>
      </div>
    </div>
  );
}
