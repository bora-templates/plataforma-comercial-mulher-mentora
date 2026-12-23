-- Uma linha por venda do período, com tudo que os Resultados mostram: de onde veio,
-- se a IA participou, quando a pessoa falou pela primeira vez e qual follow-up veio antes.
-- A tela passa a somar os grupos a partir destas linhas; sales_by_source fica sem uso.
--
-- grupo (cada venda entra em um só, nesta ordem):
--   link        comprou pelo link que a IA mandou (código wa- no sck da Hotmart)
--   conversou   escreveu no WhatsApp nos 30 dias antes, a IA respondeu, e comprou por outro caminho
--   equipe      escreveu no WhatsApp e só a equipe respondeu
--   so_recebeu  recebeu mensagem da IA (recuperação de carrinho, follow-up) e não respondeu
--   sem_ia      nenhuma conversa nos 30 dias antes da compra
-- toque: a última mensagem automática antes da compra (follow-up da conversa ou aviso de pagamento
-- em aberto), com a hora e se a pessoa respondeu depois dela.
CREATE OR REPLACE FUNCTION whatsapp_hub.sales_detail(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (
  deal_id uuid, won_at timestamptz, cliente text, produtos text, valor numeric, pagamento text,
  grupo text, origem text, primeira_msg timestamptz, toque text, toque_em timestamptz, respondeu_toque boolean
)
LANGUAGE sql STABLE SET search_path TO 'whatsapp_hub', 'public', 'pg_temp' AS $$
  WITH w AS (
    SELECT d.id, d.contact_id, d.won_at, COALESCE(d.value, 0) AS value, COALESCE(NULLIF(btrim(ct.name), ''), d.title) AS cliente,
           COALESCE((SELECT string_agg(p.name, ' e ' ORDER BY p.name) FROM deal_products dp JOIN products p ON p.id = dp.product_id
                      WHERE dp.deal_id = d.id),
                    (SELECT e.product_name FROM hotmart_events e WHERE e.deal_id = d.id AND e.result IN ('venda', 'ja_registrada')
                      ORDER BY e.occurred_at LIMIT 1)) AS produtos,
           (SELECT e.payment_type FROM hotmart_events e WHERE e.deal_id = d.id AND e.result IN ('venda', 'ja_registrada')
             ORDER BY e.occurred_at LIMIT 1) AS pay,
           (SELECT e.origin_code FROM hotmart_events e
             WHERE e.deal_id = d.id AND e.result IN ('venda', 'ja_registrada') AND e.origin_code IS NOT NULL
             ORDER BY e.occurred_at LIMIT 1) AS code
      FROM deals d JOIN contacts ct ON ct.id = d.contact_id
     WHERE d.status = 'won' AND d.archived_at IS NULL AND d.won_at >= p_from AND d.won_at <= p_to
       AND NOT _contato_de_teste(d.org_id, ct.phone)
  ), msg AS (
    SELECT w.id, m.direction, m.sender_type, m.created_at, m.id AS message_id
      FROM w JOIN conversations c ON c.contact_id = w.contact_id JOIN messages m ON m.conversation_id = c.id
     WHERE m.created_at < w.won_at AND m.created_at > w.won_at - interval '30 days'
       AND NOT COALESCE(m.is_private_note, false)
  ), touch AS (
    SELECT DISTINCT ON (x.id) x.id, x.created_at, x.label
      FROM (
        SELECT msg.id, msg.created_at,
               CASE f.step WHEN 1 THEN '1º follow-up' WHEN 2 THEN '2º follow-up' WHEN 3 THEN '3º follow-up' ELSE 'Último aviso' END AS label
          FROM msg JOIN ai_follow_ups f ON f.message_id = msg.message_id
        UNION ALL
        SELECT msg.id, msg.created_at, 'Aviso de pagamento em aberto'
          FROM msg JOIN ai_payment_touches t ON t.message_id = msg.message_id
      ) x
     ORDER BY x.id, x.created_at DESC
  ), s AS (
    SELECT w.*,
           EXISTS (SELECT 1 FROM msg WHERE msg.id = w.id AND msg.direction = 'inbound') AS wrote,
           EXISTS (SELECT 1 FROM msg WHERE msg.id = w.id AND msg.direction = 'outbound' AND msg.sender_type = 'ai') AS ai,
           (SELECT min(msg.created_at) FROM msg WHERE msg.id = w.id AND (msg.direction = 'inbound' OR msg.sender_type = 'ai')) AS first_at,
           t.label, t.created_at AS touch_at,
           EXISTS (SELECT 1 FROM msg WHERE msg.id = w.id AND msg.direction = 'inbound' AND msg.created_at > t.created_at) AS answered
      FROM w LEFT JOIN touch t ON t.id = w.id
  )
  SELECT s.id, s.won_at, s.cliente, s.produtos, s.value,
         CASE s.pay WHEN 'PIX' THEN 'Pix' WHEN 'PIX_AUTOMATIC' THEN 'Pix' WHEN 'CREDIT_CARD' THEN 'Cartão'
                    WHEN 'HOTMART_INSTALLMENTS' THEN 'Boleto ou Pix parcelado' WHEN 'BILLET' THEN 'Boleto'
                    WHEN 'NUPAY' THEN 'NuPay' ELSE s.pay END,
         CASE
           WHEN s.code LIKE 'wa-%' THEN 'link'
           WHEN s.wrote AND s.ai THEN 'conversou'
           WHEN s.wrote THEN 'equipe'
           WHEN s.ai THEN 'so_recebeu'
           ELSE 'sem_ia' END,
         CASE
           WHEN s.code LIKE 'wa-%' THEN 'WhatsApp da IA'
           WHEN s.code ~* '^(fb|ig|meta|facebook|instagram)\|' THEN 'Anúncio no Facebook ou Instagram'
           WHEN s.code ~* '^google' THEN 'Google'
           WHEN s.code ~* '^youtube' THEN 'YouTube'
           WHEN s.code ~* '^manychat' THEN 'ManyChat no Instagram'
           WHEN s.code ~* 'organico' THEN 'Orgânico'
           WHEN s.code ~* '^hotmart' THEN 'Página da Hotmart'
           WHEN s.code IS NULL OR btrim(s.code) = '' THEN 'Sem origem marcada'
           ELSE 'Outra origem' END,
         s.first_at, s.label, s.touch_at, s.answered
    FROM s;
$$;
REVOKE ALL ON FUNCTION whatsapp_hub.sales_detail(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION whatsapp_hub.sales_detail(timestamptz, timestamptz) TO authenticated, service_role;
