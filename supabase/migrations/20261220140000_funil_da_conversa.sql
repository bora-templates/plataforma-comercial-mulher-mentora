-- Até onde as pessoas chegaram na conversa, entre quem escreveu no período.
-- Cada etapa conta quem chegou nela, nesta ordem:
--   escreveram        mandaram mensagem no WhatsApp
--   responderam       escreveram de novo depois da primeira resposta da IA
--   receberam_valor   receberam da IA uma mensagem com preço (R$)
--   receberam_link    receberam da IA um link de pagamento da Hotmart
--   compraram         compraram depois da primeira mensagem
--   compraram_do_link compraram entre os que receberam o link
-- Números da equipe e de teste ficam fora.
CREATE OR REPLACE FUNCTION whatsapp_hub.conversation_funnel(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (escreveram bigint, responderam bigint, receberam_valor bigint, receberam_link bigint, compraram bigint, compraram_do_link bigint)
LANGUAGE sql STABLE SET search_path TO 'whatsapp_hub', 'public', 'pg_temp' AS $$
  WITH c AS (
    SELECT c.id, c.contact_id,
           (SELECT min(m.created_at) FROM messages m WHERE m.conversation_id = c.id AND m.direction = 'inbound') AS wrote_at
      FROM conversations c JOIN contacts ct ON ct.id = c.contact_id
     WHERE NOT _contato_de_teste(c.org_id, ct.phone)
  ), p AS (
    SELECT c.*,
           (SELECT min(m.created_at) FROM messages m WHERE m.conversation_id = c.id AND m.sender_type = 'ai'
             AND m.direction = 'outbound' AND m.created_at > c.wrote_at) AS ai_at,
           EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.sender_type = 'ai'
                    AND m.direction = 'outbound' AND m.created_at >= c.wrote_at AND m.content ~ 'R\$ ?[0-9]') AS valor,
           (SELECT min(m.created_at) FROM messages m WHERE m.conversation_id = c.id AND m.sender_type = 'ai'
             AND m.direction = 'outbound' AND m.created_at >= c.wrote_at AND m.content LIKE '%pay.hotmart.com%') AS link_at,
           EXISTS (SELECT 1 FROM deals d WHERE d.contact_id = c.contact_id AND d.status = 'won'
                    AND d.archived_at IS NULL AND d.won_at > c.wrote_at) AS comprou
      FROM c WHERE c.wrote_at >= p_from AND c.wrote_at <= p_to
  )
  SELECT count(*),
         count(*) FILTER (WHERE ai_at IS NOT NULL AND EXISTS (
           SELECT 1 FROM messages m WHERE m.conversation_id = p.id AND m.direction = 'inbound' AND m.created_at > p.ai_at)),
         count(*) FILTER (WHERE valor),
         count(link_at),
         count(*) FILTER (WHERE comprou),
         count(*) FILTER (WHERE comprou AND link_at IS NOT NULL)
    FROM p;
$$;
REVOKE ALL ON FUNCTION whatsapp_hub.conversation_funnel(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION whatsapp_hub.conversation_funnel(timestamptz, timestamptz) TO authenticated, service_role;
