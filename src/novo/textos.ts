// Textos das telas reaproveitadas, com os nomes do modelo novo. A troca é só por
// trecho inteiro de tela: um nome de pessoa, de disparo ou o texto de uma
// mensagem nunca é alterado. O modelo atual não passa por aqui.
const IA = 'IA';
const T: Record<string, string> = {
  'Atendente IA': IA,
  'Atendente IA → Horário de atendimento': `${IA} → Atendimento`,
  Canais: 'WhatsApp e Instagram',
  // Disparos
  'Nova campanha': 'Novo disparo', 'Nome da campanha': 'Nome do disparo', 'Criar campanha': 'Criar disparo', campanha: 'disparo', campanhas: 'disparos',
  'Campanha:': 'Disparo:', 'Template:': 'Modelo:', 'Nenhuma campanha ainda': 'Nenhum disparo ainda', 'Performance por campanha': 'Resultado por disparo',
  'Nenhuma campanha no período.': 'Nenhum disparo no período.',
  'Crie sua primeira campanha usando um template aprovado pela Meta.': 'Crie o primeiro disparo com um modelo aprovado pela Meta.',
  'Variáveis do template': 'Informações que mudam no texto', 'Nome do contato': 'Nome da pessoa', 'Todos os contatos': 'Todas as pessoas', 'Por tags': 'Por etiqueta',
  'Tags (OR entre elas)': 'Etiquetas (basta ter uma delas)', 'Selecione pelo menos uma tag para continuar.': 'Escolha pelo menos uma etiqueta para continuar.',
  'Nenhum contato corresponde a este filtro. A campanha não pode avançar.': 'Ninguém corresponde a este filtro. Mude o filtro para continuar.',
  'Nenhum template aprovado. Vá em Templates → submeta um para a Meta e aguarde aprovação.': 'Nenhum modelo aprovado. Crie um em Modelos aprovados e aguarde a resposta da Meta.',
  'Fallback se o contato não tiver nome (ex.: Cliente)': 'O que usar se a pessoa não tiver nome (ex.: cliente)',
  'Sem fallback, contatos sem o dado preenchido não recebem a campanha.': 'Se ficar vazio, quem não tem esse dado não recebe o disparo.',
  'Variáveis de oportunidade usam a oportunidade mais recente de cada pessoa e são enviadas individualmente (pode levar mais tempo em audiências grandes).': 'Os dados de venda usam a venda mais recente de cada pessoa. Com muita gente, o envio demora mais.',
  'A data escolhida já passou. Escolha um horário futuro (a campanha dispararia imediatamente).': 'A data escolhida já passou. Escolha um horário futuro.',
  'Nome da oportunidade': 'Nome da venda', 'Produtos da oportunidade': 'Produtos da venda', 'Valor da oportunidade em R$': 'Valor da venda em R$',
  // Modelos
  'Novo template': 'Novo modelo', 'Editar template': 'Editar modelo', template: 'modelo', templates: 'modelos', 'Template aprovado': 'Modelo aprovado', 'Template aprovado…': 'Modelo aprovado…',
  'Templates enviados passam por análise da Meta, que costuma levar de': 'A Meta analisa cada modelo enviado, e isso costuma levar de',
  'Nenhum template criado ainda.': 'Nenhum modelo criado ainda.', MARKETING: 'Promoção', UTILITY: 'Aviso', Categoria: 'Tipo', Status: 'Situação',
  'Reiniciar com template': 'Retomar com modelo aprovado', 'Enviar template': 'Enviar modelo',
  'O contato está fora da janela de 24h. A Meta só permite reabrir a conversa com um template aprovado.': 'Passaram 24 horas da última mensagem da pessoa. A Meta só deixa retomar com um modelo aprovado.',
  'Nenhum template aprovado. Crie e aprove um em Templates.': 'Nenhum modelo aprovado. Crie um em Campanhas, na aba Modelos aprovados.',
  'Atendimento livre não precisa de template: responda dentro da janela de 24h direto pelo Inbox.': 'Até 24 horas depois da última mensagem da pessoa, responda direto em Conversas, sem modelo.',
  'Em campanhas, cada variável pode ser o nome do contato (personalizado por destinatário) ou um valor fixo igual para todos. Você escolhe ao criar a campanha. Em envios 1:1 (inbox e automações) você preenche os valores na hora.': 'Nos disparos, cada variável pode ser o nome da pessoa ou um valor igual para todos. Você escolhe ao criar o disparo. Em Conversas, você preenche na hora.',
  Variáveis: 'Informações que mudam',
  // Mensagens automáticas
  'Nova regra': 'Nova mensagem automática', 'Nova automação': 'Nova regra de etapa', 'Salvar automação': 'Salvar regra', 'Nome da automação': 'Nome da regra',
  'Nenhuma regra de follow-up. Crie regras por tempo de inatividade, tempo sem compra ou sem resposta após campanhas.': 'Nenhuma mensagem automática. Crie a primeira por tempo parado, tempo sem comprar ou falta de resposta a um disparo.',
  'Nenhuma automação neste funil. Crie a primeira: quando alguém entrar numa etapa, o CRM executa as ações automaticamente (tags, próxima ação, mensagens, atribuição…).': 'Nenhuma regra neste funil. Crie a primeira: quando alguém entrar em uma etapa, a plataforma coloca etiqueta, agenda, envia mensagem ou passa para alguém da equipe.',
  'Sem resposta após campanha': 'Sem resposta após um disparo', 'Sem resposta (após campanha)': 'Sem resposta (após um disparo)', 'Campanha (opcional; vazio = todas)': 'Disparo (vazio vale para todos)', 'Todas as campanhas': 'Todos os disparos',
  'API Oficial (Meta): template aprovado': 'Número oficial: modelo aprovado', 'API Não Oficial (UAZAPI): texto livre': 'Número por QR code: texto livre', 'Reengajamento de campanha usa a API oficial': 'Depois de um disparo, só o número oficial',
  'Ao ativar follow-ups com a UAZAPI (API Não Oficial) o risco de banimento do número é maior.': 'Mensagens automáticas pelo número por QR code aumentam o risco de o WhatsApp bloquear o número.',
  'Template aprovado da Meta': 'Modelo aprovado pela Meta', 'Mensagem do follow-up': 'Mensagem', 'Qualquer tag': 'Qualquer etiqueta', 'Adicionar tag': 'Colocar etiqueta', 'Tag…': 'Etiqueta…', 'Disparar template (API oficial)': 'Enviar modelo aprovado',
  'Mensagem de texto (sai pelo canal da conversa, Zernio ou UAZAPI; na API oficial exige janela de 24h aberta)': 'Mensagem de texto (no número oficial, só até 24 horas depois da última mensagem da pessoa)',
  'Esta conta ainda está sem horário de atendimento salvo, então o follow-up pode sair a qualquer hora, inclusive de madrugada. Salve o horário em': 'Ainda não há horário de atendimento salvo, então a mensagem automática pode sair a qualquer hora, até de madrugada. Salve o horário em',
  'Métricas de disparo': 'Resultado dos disparos', 'Disparo WhatsApp': 'WhatsApp', 'Inbound (verde) vs outbound (azul) no período': 'Mensagens recebidas e enviadas no período', Humano: 'Equipe',
  // Links de origem
  'Gere URLs rastreáveis com UTMs. A origem de cada pessoa (orgânico/pago, canal, campanha) é derivada automaticamente desses parâmetros.': 'Use um link diferente em cada lugar. Quem chegar por ele já entra marcado com o canal e a campanha.',
  'Presets por canal': 'Onde você vai usar', 'URL base *': 'Para onde o link leva *', 'utm_source *': 'Rede (utm_source) *', 'utm_medium *': 'Tipo (utm_medium) *', utm_campaign: 'Campanha (utm_campaign)', 'utm_content (anúncio/criativo)': 'Anúncio ou post (utm_content)', utm_term: 'Palavra-chave (utm_term)', 'Rótulo (opcional)': 'Nome para você achar depois', 'URL final': 'Link pronto', 'Salvar no histórico': 'Salvar link', 'Histórico de URLs': 'Links salvos', 'Nenhuma URL gerada ainda.': 'Nenhum link salvo ainda.', 'Regras de canal (UTM)': 'Como cada link vira um canal',
  // Pessoas
  'Novo contato': 'Nova pessoa', 'Editar contato': 'Editar pessoa', 'Criar contato': 'Cadastrar', 'Importar contatos': 'Importar planilha', Tags: 'Etiquetas', 'Gerenciar tags': 'Etiquetas', 'Nova tag': 'Nova etiqueta', 'Nenhuma tag criada ainda.': 'Nenhuma etiqueta criada ainda.', 'Tags ajudam a segmentar contatos para campanhas e filtros.': 'As etiquetas servem para montar filas, filtros e disparos.', 'Campos personalizados': 'Outros dados', 'Campos customizados': 'Outros dados', contatos: 'pessoas', contato: 'pessoa',
  Oportunidades: 'Vendas', 'Nenhuma oportunidade.': 'Nenhuma venda.', 'Abrir oportunidade': 'Abrir nova venda', 'Nova oportunidade': 'Nova venda', 'Título da oportunidade': 'Produto ou assunto', 'Oportunidade…': 'Qual venda…', 'Vincular canal': 'Unir canal', Vincular: 'Unir', 'Canais vinculados': 'Outros canais da pessoa', 'Nenhum canal vinculado.': 'Nenhum outro canal.', 'Primeiro registro:': 'Primeiro contato:', 'Canal / Origem': 'Veio por',
  'Associe um Instagram (@usuário/ID) ou WhatsApp (E.164) a este contato para unificar as conversas dos dois canais.': 'Coloque o Instagram ou o WhatsApp desta pessoa para as duas conversas ficarem na mesma ficha.',
  // Funil
  Ganho: 'Fechou', Perdido: 'Não fechou', 'Confirmar perda': 'Confirmar', 'Motivo da perda (opcional)': 'Por que não fechou?', 'De onde veio (UTM)': 'De onde veio', 'Sem parâmetros de origem (UTM). Cadastro manual ou entrada direta.': 'Sem origem marcada. Cadastro feito à mão ou chegada direta.', Contato: 'Pessoa', 'Termo (utm_term)': 'Palavra-chave', 'Mover oportunidades desta etapa para:': 'Passar as vendas desta etapa para:', 'Gerenciar funis': 'Funis e etapas',
  'Marcar como ganho': 'Fechou', 'Marcar como perdido': 'Não fechou', 'Selecionar produtos…': 'Escolher produtos…', 'Adicionar tags…': 'Colocar etiqueta…', 'Ainda não comprou': 'Ainda não comprou',
  // Recompra
  'Clientes ativos (90d)': 'Clientes nos últimos 90 dias', 'Ticket médio': 'Valor médio por venda', 'Média produtos/cliente': 'Produtos por cliente', 'Predição de recompra': 'Quem pode comprar de novo', 'Subir Excel/CSV': 'Importar vendas antigas', 'Rodar agora': 'Calcular agora', 'Disparo automático (WABA)': 'Enviar sozinho', 'Template de recompra (aprovado na Meta):': 'Modelo aprovado para esta mensagem:', 'Ciclo de compra': 'De quanto em quanto tempo compra', 'Próxima prevista': 'Próxima compra',
  'Disparo automático desligado (kill-switch). O cron calcula as predições diariamente, mas nenhuma mensagem é enviada até você ligar.': 'Envio sozinho desligado. A lista é calculada todo dia, e nenhuma mensagem sai até você ligar.',
  'Sem predições ainda. Suba um relatório com histórico e rode a predição.': 'Ainda sem lista. Importe as vendas antigas e calcule.',
  // Materiais e ajustes
  'Texto indexado com embeddings, consumido pelo agente IA via RAG': `Documentos que a ${IA} lê para responder`,
  'Nome e foto exibidos para a equipe na inbox e nas atribuições.': 'Nome e foto que a equipe vê em Conversas.',
  Role: 'Papel', Operador: 'Atendente', operador: 'atendente', Owner: 'Dono da conta', Admin: 'Administrador',
  'Distribuição automática de conversas': `Quem recebe quando a ${IA} passa a conversa`, 'Fila de rodízio': 'Ordem de quem recebe', 'Rodízio no handoff': 'Rodízio', 'Adicionar à fila': 'Colocar na ordem', 'Número com operador vinculado': 'Número com atendente fixo',
  'Como uma conversa ganha responsável, nesta ordem:': 'A conversa ganha um responsável nesta ordem:',
  'Fila vazia. Enquanto assim, o handoff continua notificando toda a equipe.': 'Ninguém na ordem. Enquanto isso, toda a equipe recebe o aviso.',
  'Cada operador pode ter o próprio número. Vincule um operador a um número e as conversas que chegarem por ele serão atribuídas automaticamente.': 'Cada pessoa da equipe pode ter o próprio número. As conversas que chegarem por ele já ficam com ela.',
  'Números de WhatsApp': 'WhatsApp e Instagram', Oficial: 'Número oficial', UAZAPI: 'Número por QR code', 'sem janela de 24h': 'sem prazo de 24 horas', 'via Zernio (Meta)': 'pela Meta', 'WhatsApp via UAZAPI': 'WhatsApp por QR code', 'Instância própria · sem janela de 24h · ideal para o número de cada operador': 'Conecta lendo o QR code no celular. Bom para o número de cada atendente.', 'Adicionar instância': 'Adicionar número', 'Nova instância UAZAPI': 'Novo número por QR code',
  'Nenhuma instância UAZAPI conectada. Cada operador pode conectar o próprio número clicando em "Adicionar instância".': 'Nenhum número por QR code. Cada pessoa da equipe pode conectar o dela em Adicionar número.',
  'Mídias do agente': 'Imagens, áudios e arquivos', 'Suba as mídias que o agente pode enviar. O arquivo fica no Storage e a URL pública é usada no envio. Referencie o rótulo no prompt para instruir em que momento da conversa enviá-las.': `Arquivos que a ${IA} pode mandar na conversa. Diga em cada um quando ele deve ser enviado.`, 'Enviar mídia': 'Salvar arquivo', 'Mídias cadastradas': 'Arquivos salvos', 'Nenhuma mídia ainda.': 'Nenhum arquivo ainda.', 'Nova entrada': 'Novo documento', 'Nenhuma entrada ainda. Adicione texto ou URL pra o agente IA consultar.': `Nenhum documento ainda. Adicione um texto ou um link para a ${IA} consultar.`,
  Contas: 'Empresas', 'Nova organização': 'Nova empresa', Organização: 'Empresa', 'Nenhuma organização ainda.': 'Nenhuma empresa ainda.', 'Renomear organização': 'Mudar o nome da empresa', 'Gerencie todas as organizações desta instância. Entre como suporte para operar em nome de uma delas.': 'Todas as empresas que usam esta plataforma. Entre em uma para cuidar dela.',
};

// O único trecho trocado no meio de uma frase: o caminho até o horário.
const LUGAR = 'Atendente IA → Horário de atendimento';
const ATRIBUTOS = ['placeholder', 'title', 'aria-label'];
const limpo = (s: string) => s.replace(/\s+/g, ' ').trim();

function trocarTexto(n: Text) {
  const v = n.nodeValue ?? '';
  const t = limpo(v);
  const novo = T[t] ?? (t.includes(LUGAR) ? t.replace(LUGAR, T[LUGAR]) : undefined);
  if (novo && novo !== t) n.nodeValue = v.match(/^\s*/)![0] + novo + v.match(/\s*$/)![0];
}
function trocar(raiz: Node) {
  if (raiz.nodeType === Node.TEXT_NODE) return trocarTexto(raiz as Text);
  if (raiz.nodeType !== Node.ELEMENT_NODE) return;
  const w = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n: Node | null = raiz; n; n = w.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) trocarTexto(n as Text);
    else for (const a of ATRIBUTOS) {
      const v = (n as Element).getAttribute(a);
      const novo = v && T[limpo(v)];
      if (novo && novo !== v) (n as Element).setAttribute(a, novo);
    }
  }
}

// O React só reescreve um texto quando ele muda no componente, e aí o
// observador troca de novo.
export function usarTextosNovos(raiz: HTMLElement): () => void {
  trocar(raiz);
  const o = new MutationObserver((ms) => {
    for (const m of ms) {
      if (m.type === 'childList') m.addedNodes.forEach(trocar);
      else trocar(m.target);
    }
  });
  o.observe(raiz, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATRIBUTOS });
  return () => o.disconnect();
}
