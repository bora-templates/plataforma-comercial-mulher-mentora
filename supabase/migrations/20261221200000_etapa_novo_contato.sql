-- A primeira etapa do funil passa a se chamar "Novo contato": "Chegou agora"
-- dava a entender que a pessoa tinha acabado de escrever.
UPDATE whatsapp_hub.stages SET name = 'Novo contato' WHERE name = 'Chegou agora';

CREATE OR REPLACE FUNCTION whatsapp_hub.seed_org_pipelines(p_org UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = whatsapp_hub, pg_temp
AS $$
DECLARE
  v_vendas    UUID;
  v_pos_venda UUID;
BEGIN
  -- Uma semente por organização de cada vez, para duas chamadas juntas não
  -- criarem funil em dobro.
  PERFORM pg_advisory_xact_lock(hashtext('seed_org_pipelines:' || p_org::text));

  IF EXISTS (SELECT 1 FROM whatsapp_hub.pipelines WHERE org_id = p_org) THEN
    RETURN;
  END IF;

  INSERT INTO whatsapp_hub.pipelines (org_id, name, kind, position, is_default)
  VALUES (p_org, 'Vendas', 'comercial', 0, true)
  RETURNING id INTO v_vendas;

  INSERT INTO whatsapp_hub.stages
    (org_id, pipeline_id, name, position, is_won, is_lost, probability, ai_criteria)
  VALUES
    (p_org, v_vendas, 'Novo contato',   0, false, false, 23,  NULL),
    (p_org, v_vendas, 'Em conversa',    1, false, false, 45,
     'O cliente já disse o que precisa ou fez uma pergunta sobre o produto ou o serviço, e ainda não recebeu preço nem proposta. Cumprimento sozinho, como oi ou bom dia, não conta.'),
    (p_org, v_vendas, 'Recebeu oferta', 2, false, false, 68,
     'O atendimento já informou o preço, as condições de pagamento ou enviou a proposta.'),
    (p_org, v_vendas, 'Decidindo',      3, false, false, 90,
     'O cliente já conhece o preço e está decidindo: pediu desconto, perguntou como pagar, disse que vai pensar ou que vai conversar com alguém.'),
    (p_org, v_vendas, 'Fechou',         4, true,  false, 100,
     'O cliente confirmou a compra, mandou o comprovante ou disse que já pagou.'),
    (p_org, v_vendas, 'Não fechou',     5, false, true,  0,
     'O cliente disse com clareza que não quer, que desistiu ou que comprou em outro lugar.');

  INSERT INTO whatsapp_hub.pipelines (org_id, name, kind, position, is_default)
  VALUES (p_org, 'Pós-venda', 'comercial', 1, false)
  RETURNING id INTO v_pos_venda;

  INSERT INTO whatsapp_hub.stages
    (org_id, pipeline_id, name, position, is_won, is_lost, probability)
  VALUES
    (p_org, v_pos_venda, 'Onboarding',     0, false, false, 30),
    (p_org, v_pos_venda, 'Em andamento',   1, false, false, 60),
    (p_org, v_pos_venda, 'Acompanhamento', 2, false, false, 90),
    (p_org, v_pos_venda, 'Concluído',      3, true,  false, 100);
END;
$$;
REVOKE EXECUTE ON FUNCTION whatsapp_hub.seed_org_pipelines(UUID) FROM PUBLIC, authenticated, anon;
