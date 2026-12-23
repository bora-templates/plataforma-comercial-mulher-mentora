-- Configuração inicial. Rode uma vez só no SQL Editor do Supabase, depois do /setup.
-- Antes, troque tudo que está entre < e >.
-- O funil "Vendas" já nasce pronto; a etapa "Recebeu o link" é acrescentada aqui.
BEGIN;
WITH o AS (SELECT id FROM whatsapp_hub.organizations WHERE slug = 'principal'),
     p AS (SELECT id FROM whatsapp_hub.pipelines WHERE org_id = (SELECT id FROM o) AND kind = 'comercial' AND is_default LIMIT 1),
     f AS (SELECT position FROM whatsapp_hub.stages WHERE pipeline_id = (SELECT id FROM p) AND is_won),
     m AS (UPDATE whatsapp_hub.stages SET position = position + 1 WHERE pipeline_id = (SELECT id FROM p) AND position >= (SELECT position FROM f)
           AND NOT EXISTS (SELECT 1 FROM whatsapp_hub.stages WHERE pipeline_id = (SELECT id FROM p) AND name = 'Recebeu o link') RETURNING 1)
INSERT INTO whatsapp_hub.stages (org_id, pipeline_id, name, position, ai_criteria)
SELECT (SELECT id FROM o), (SELECT id FROM p), 'Recebeu o link', (SELECT position FROM f),
       'O atendimento enviou o link de pagamento (endereço <pay.hotmart.com> ou <chk.eduzz.com>) e o cliente ainda não confirmou a compra.'
WHERE (SELECT count(*) FROM m) > 0;

UPDATE whatsapp_hub.ai_agent_config SET
  reply_delay_seconds = 34,     -- espera por rajada; resposta total perto de 45 s
  auto_move_leads = true,
  test_mode = true,             -- SEMPRE nasce em teste
  test_allowlist = ARRAY['<SEU WHATSAPP, ex.: 5511900000000>'],
  variables = jsonb_build_object('nome_do_agente', '<NOME>')
WHERE org_id = (SELECT id FROM whatsapp_hub.organizations WHERE slug = 'principal');

-- Retorno automático nasce desligado.
INSERT INTO whatsapp_hub.ai_follow_up_config (org_id, enabled, delay_minutes, start_hour, end_hour)
SELECT id, false, '{60,300,1320}', 8, 21 FROM whatsapp_hub.organizations WHERE slug = 'principal'
ON CONFLICT (org_id) DO NOTHING;

-- Modelos da Meta (rascunho). Sem botão. Enviar para aprovação em Campanhas › Modelos aprovados.
WITH o AS (SELECT id FROM whatsapp_hub.organizations WHERE slug = 'principal'), t AS (
  INSERT INTO whatsapp_hub.templates (org_id, name, category, language, status, header_type, body, buttons, variables)
  SELECT o.id, v.name, 'marketing', 'pt_BR', 'draft', 'none', v.body, '[]'::jsonb, v.vars FROM o, (VALUES
    ('data_combinada',     'Oi, {{1}}! Aqui é a <NOME>, do <EMPRESA>. A gente combinou de voltar a falar hoje sobre {{2}}. Ainda quer garantir o seu acesso? Me responde por aqui.', '{"1":"Ana","2":"<EXEMPLO>"}'::jsonb),
    ('retorno_3_dias',     'Oi, {{1}}! Aqui é a <NOME>, do <EMPRESA>. Você me perguntou sobre {{2}} e a conversa parou no meio. Ficou alguma dúvida que eu possa tirar? Me responde por aqui.', '{"1":"Ana","2":"<EXEMPLO>"}'),
    ('pagamento_recusado', 'Oi, {{1}}! Aqui é a <NOME>, do <EMPRESA>. Vi que o pagamento de {{2}} não passou no cartão. Quer que eu te ajude a tentar de novo ou a pagar de outro jeito? Me responde por aqui.', '{"1":"Ana","2":"<EXEMPLO>"}'),
    ('pagamento_aberto',   'Oi, {{1}}! Aqui é a <NOME>, do <EMPRESA>. Vi que você começou a comprar {{2}} e não chegou a concluir. Teve algum problema na hora de pagar? Me responde por aqui.', '{"1":"Ana","2":"<EXEMPLO>"}')
  ) v(name, body, vars) RETURNING id, name)
UPDATE whatsapp_hub.ai_follow_up_config c SET
  return_template_id = (SELECT id FROM t WHERE name = 'data_combinada'), last_template_id = (SELECT id FROM t WHERE name = 'retorno_3_dias'),
  payment_failed_template_id = (SELECT id FROM t WHERE name = 'pagamento_recusado'), payment_open_template_id = (SELECT id FROM t WHERE name = 'pagamento_aberto')
WHERE c.org_id = (SELECT id FROM o);
COMMIT;
