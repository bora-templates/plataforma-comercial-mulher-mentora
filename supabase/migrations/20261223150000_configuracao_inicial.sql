-- ============================================================================
-- Configuração inicial pela tela da IA, no lugar do arquivo que era colado no
-- SQL Editor: nome da IA, modo de teste com o número informado, etapa
-- "Recebeu o link" e rascunhos dos modelos da Meta. Só o administrador chama.
-- Rodar de novo não repete etapa nem modelo e não apaga número já liberado.
-- ============================================================================
CREATE OR REPLACE FUNCTION whatsapp_hub.configuracao_inicial(p_nome text, p_empresa text, p_exemplo text, p_whatsapp text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = whatsapp_hub, public, pg_temp AS $$
DECLARE
  o uuid := current_org_id();
  v_nome text := btrim(p_nome);
  v_empresa text := btrim(p_empresa);
  v_exemplo text := btrim(p_exemplo);
  v_whatsapp text := btrim(p_whatsapp);
  v_funil uuid;
  v_fim int;
  v_inicio text;
BEGIN
  IF o IS NULL OR NOT current_org_active() OR current_user_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Só o administrador faz a configuração inicial.' USING ERRCODE = '42501';
  END IF;
  IF coalesce(length(v_nome), 0) NOT BETWEEN 1 AND 60 OR coalesce(length(v_empresa), 0) NOT BETWEEN 1 AND 60
     OR coalesce(length(v_exemplo), 0) NOT BETWEEN 1 AND 80
     OR length(regexp_replace(coalesce(v_whatsapp, ''), '\D', '', 'g')) NOT BETWEEN 10 AND 15 THEN
    RAISE EXCEPTION 'Preencha os quatro campos, com o WhatsApp completo e DDD.' USING ERRCODE = '22023';
  END IF;

  UPDATE ai_agent_config SET
    reply_delay_seconds = 34,   -- espera quem manda várias mensagens seguidas
    auto_move_leads = true,
    test_mode = true,
    test_allowlist = CASE WHEN v_whatsapp = ANY (test_allowlist) OR cardinality(test_allowlist) >= 20 THEN test_allowlist ELSE test_allowlist || v_whatsapp END,
    variables = coalesce(variables, '{}'::jsonb) || jsonb_build_object('nome_do_agente', v_nome, 'nome_da_empresa', v_empresa)
  WHERE org_id = o;
  IF NOT FOUND THEN RAISE EXCEPTION 'A IA desta empresa ainda não foi criada.'; END IF;

  SELECT id INTO v_funil FROM pipelines WHERE org_id = o AND kind = 'comercial' AND is_default LIMIT 1;
  SELECT min(position) INTO v_fim FROM stages WHERE pipeline_id = v_funil AND is_won;
  IF v_fim IS NOT NULL AND NOT EXISTS (SELECT 1 FROM stages WHERE pipeline_id = v_funil AND name = 'Recebeu o link') THEN
    UPDATE stages SET position = position + 1 WHERE pipeline_id = v_funil AND position >= v_fim;
    INSERT INTO stages (org_id, pipeline_id, name, position, ai_criteria)
    VALUES (o, v_funil, 'Recebeu o link', v_fim, 'O atendimento enviou o link de pagamento e o cliente ainda não confirmou a compra.');
  END IF;

  v_inicio := format('Oi, {{1}}! Aqui é %s, da equipe %s. ', v_nome, v_empresa);
  INSERT INTO templates (org_id, name, category, language, status, header_type, body, buttons, variables)
  SELECT o, v.nome, 'marketing', 'pt_BR', 'draft', 'none', v_inicio || v.texto || ' Me responde por aqui.', '[]'::jsonb, jsonb_build_object('1', 'Ana', '2', v_exemplo)
    FROM (VALUES
      ('data_combinada',     'A gente combinou de voltar a falar hoje sobre {{2}}. Ainda faz sentido para você?'),
      ('retorno_3_dias',     'Você me perguntou sobre {{2}} e a conversa parou no meio. Ficou alguma dúvida que eu possa tirar?'),
      ('pagamento_recusado', 'Vi que o pagamento de {{2}} não passou no cartão. Quer que eu te ajude a tentar de novo ou a pagar de outro jeito?'),
      ('pagamento_aberto',   'Vi que você começou a comprar {{2}} e não chegou a concluir. Teve algum problema na hora de pagar?')
    ) v(nome, texto)
  ON CONFLICT (org_id, name) DO NOTHING;

  -- O retorno automático continua como está; quem nunca abriu a tela nasce com ele desligado.
  INSERT INTO ai_follow_up_config (org_id) VALUES (o) ON CONFLICT (org_id) DO NOTHING;
  UPDATE ai_follow_up_config SET
    return_template_id         = coalesce(return_template_id,         (SELECT id FROM templates WHERE org_id = o AND name = 'data_combinada')),
    last_template_id           = coalesce(last_template_id,           (SELECT id FROM templates WHERE org_id = o AND name = 'retorno_3_dias')),
    payment_failed_template_id = coalesce(payment_failed_template_id, (SELECT id FROM templates WHERE org_id = o AND name = 'pagamento_recusado')),
    payment_open_template_id   = coalesce(payment_open_template_id,   (SELECT id FROM templates WHERE org_id = o AND name = 'pagamento_aberto'))
  WHERE org_id = o;
END $$;
REVOKE ALL ON FUNCTION whatsapp_hub.configuracao_inicial(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION whatsapp_hub.configuracao_inicial(text, text, text, text) TO authenticated;
