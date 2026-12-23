-- De onde veio cada venda do período, sem misturar o que a IA fez com o que veio
-- de anúncio, busca ou página. Cada venda cai num grupo só, na ordem abaixo:
--   link        comprou pelo link que a IA mandou (código wa- no sck da Hotmart)
--   conversou   escreveu no WhatsApp, a IA respondeu, e comprou por outro caminho
--   equipe      escreveu no WhatsApp e só a equipe respondeu
--   so_recebeu  recebeu mensagem da IA (recuperação de carrinho, por exemplo) e não respondeu
--   sem_ia      nenhuma conversa nos 30 dias antes da compra
-- A origem vem do sck da Hotmart: anúncio da Meta, Google, YouTube, ManyChat, orgânico ou sem origem.
-- Números da equipe e de teste ficam fora. Reembolso sai da conta porque o card deixa de ser venda.
CREATE OR REPLACE FUNCTION whatsapp_hub.sales_by_source(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (grupo text, origem text, qtd bigint, valor numeric)
LANGUAGE sql STABLE SET search_path TO 'whatsapp_hub', 'public', 'pg_temp' AS $$
  WITH w AS (
    SELECT d.id, d.contact_id, d.won_at, COALESCE(d.value, 0) AS value,
           (SELECT e.origin_code FROM hotmart_events e
             WHERE e.deal_id = d.id AND e.result IN ('venda', 'ja_registrada') AND e.origin_code IS NOT NULL
             ORDER BY e.occurred_at LIMIT 1) AS code
      FROM deals d JOIN contacts ct ON ct.id = d.contact_id
     WHERE d.status = 'won' AND d.archived_at IS NULL AND d.won_at >= p_from AND d.won_at <= p_to
       AND NOT _contato_de_teste(d.org_id, ct.phone)
  ), m AS (
    SELECT w.*,
           EXISTS (SELECT 1 FROM conversations c JOIN messages x ON x.conversation_id = c.id
                    WHERE c.contact_id = w.contact_id AND x.direction = 'inbound'
                      AND x.created_at < w.won_at AND x.created_at > w.won_at - interval '30 days') AS wrote,
           EXISTS (SELECT 1 FROM conversations c JOIN messages x ON x.conversation_id = c.id
                    WHERE c.contact_id = w.contact_id AND x.direction = 'outbound' AND x.sender_type = 'ai'
                      AND x.created_at < w.won_at AND x.created_at > w.won_at - interval '30 days') AS ai
      FROM w
  )
  SELECT CASE
           WHEN code LIKE 'wa-%' THEN 'link'
           WHEN wrote AND ai THEN 'conversou'
           WHEN wrote THEN 'equipe'
           WHEN ai THEN 'so_recebeu'
           ELSE 'sem_ia' END,
         CASE
           WHEN code LIKE 'wa-%' THEN 'WhatsApp da IA'
           WHEN code ~* '^(fb|ig|meta|facebook|instagram)\|' THEN 'Anúncio no Facebook ou Instagram'
           WHEN code ~* '^google' THEN 'Google'
           WHEN code ~* '^youtube' THEN 'YouTube'
           WHEN code ~* '^manychat' THEN 'ManyChat no Instagram'
           WHEN code ~* 'organico' THEN 'Orgânico'
           WHEN code ~* '^hotmart' THEN 'Página da Hotmart'
           WHEN code IS NULL OR btrim(code) = '' THEN 'Sem origem marcada'
           ELSE 'Outra origem' END,
         count(*), sum(value)
    FROM m GROUP BY 1, 2;
$$;
REVOKE ALL ON FUNCTION whatsapp_hub.sales_by_source(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION whatsapp_hub.sales_by_source(timestamptz, timestamptz) TO authenticated, service_role;
