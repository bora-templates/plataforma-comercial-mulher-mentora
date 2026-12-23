import { useSearchParams } from 'react-router-dom';
import { FollowUpsTab } from '@/components/automations/FollowUpsTab';
import { FunnelAutomationsTab } from '@/components/automations/FunnelAutomationsTab';
import { CampaignsList } from '@/components/campaigns/CampaignsList';
import { DispatchMetrics } from '@/components/campaigns/DispatchMetrics';
import { TemplatesList } from '@/components/campaigns/TemplatesList';
import { UtmBuilder } from '@/components/campaigns/UtmBuilder';
import { UtmChannelMapEditor } from '@/components/campaigns/UtmChannelMapEditor';
import { useAppUser } from '@/app/providers/AppUserProvider';
import { IA_NOME } from './conversas-dados';
import { Antigo } from './PaginaAntiga';
import { ContatoPagamento } from './ContatoPagamento';
import { ContatoReembolso } from './ContatoReembolso';
import { RetornoDaIA } from './RetornoDaIA';
import { Abas, Topo } from './ui';

// As abas usam os nomes que os links da plataforma já usavam em ?tab=.
type Aba = 'campanhas' | 'automaticas' | 'templates' | 'metricas' | 'utms';

export default function Campanhas({ aba: inicial = 'campanhas' }: { aba?: Aba }) {
  const { role } = useAppUser();
  const [params, setParams] = useSearchParams();
  const abas = ([['campanhas', 'Disparos'], ['automaticas', 'Mensagens automáticas'], ['templates', 'Modelos aprovados'], ['metricas', 'Resultado dos disparos'], ['utms', 'Links de origem']] as [Aba, string][])
    .filter(([k]) => k !== 'automaticas' || role === 'admin');
  const pedida = params.get('tab') as Aba | null;
  const aba = abas.some(([k]) => k === pedida) ? pedida! : abas.some(([k]) => k === inicial) ? inicial : 'campanhas';
  return (
    <div className="pg">
      <Topo titulo="Campanhas" texto="Tudo o que a plataforma envia sem alguém digitar" />
      <Abas abas={abas} atual={aba} onTroca={(k) => setParams({ tab: k }, { replace: true })} />
      {aba === 'automaticas' ? (
        <>
          <h2>{`Retorno da ${IA_NOME} para quem parou de responder`}</h2>
          <RetornoDaIA />
          <h2>Quem abriu o pagamento e não concluiu</h2>
          <ContatoPagamento />
          <h2>Quem pediu reembolso</h2>
          <ContatoReembolso />
          <details className="box">
            <summary><b>Outras regras automáticas</b></summary>
            <p className="hint">{`Regras criadas por você, por tempo parado ou por etapa do funil. Elas rodam junto com o retorno da ${IA_NOME}: uma regra por tempo sem resposta pode chamar a mesma pessoa duas vezes.`}</p>
            <h2>Por tempo sem resposta ou sem compra</h2>
            <Antigo><FollowUpsTab /></Antigo>
            <h2>Quando a pessoa entra em uma etapa do funil</h2>
            <Antigo><FunnelAutomationsTab /></Antigo>
          </details>
        </>
      ) : (
        <Antigo>
          {aba === 'campanhas' ? <CampaignsList /> : aba === 'templates' ? <TemplatesList /> : aba === 'metricas' ? <DispatchMetrics /> : <div className="space-y-6"><UtmBuilder /><UtmChannelMapEditor /></div>}
        </Antigo>
      )}
    </div>
  );
}
