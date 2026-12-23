-- Vendas ligadas à IA além da conversa: quem recebeu recuperação de carrinho ou follow-up
-- da IA e comprou em até 7 dias conta como venda com a IA, mesmo sem responder. E o
-- pré-checkout da plataforma entra como caminho próprio.
--
-- A pessoa é reconhecida pelo cadastro do card e também por qualquer outro cadastro com o
-- mesmo e-mail ou os mesmos 8 últimos dígitos do telefone, do card ou da compra na Hotmart.
-- Assim, quem recebeu a mensagem num cadastro e comprou noutro continua ligado.
--
-- grupo (cada venda entra em um só, nesta ordem):
--   link          comprou pelo link que a IA mandou (código wa- no sck da Hotmart)
--   conversou     escreveu no WhatsApp nos 30 dias antes e a IA respondeu
--   so_recebeu    recebeu mensagem da IA (recuperação, follow-up) nos 7 dias antes e não respondeu
--   equipe        escreveu no WhatsApp e só a equipe respondeu
--   pre_checkout  passou pelo pré-checkout da plataforma nas 24 horas antes, sem mensagem da IA
--   sem_ia        nada disso
DROP FUNCTION IF EXISTS whatsapp_hub.sales_detail(timestamptz, timestamptz);

CREATE FUNCTION whatsapp_hub.sales_detail(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (
  deal_id uuid, won_at timestamptz, cliente text, produtos text, valor numeric, pagamento text,
  grupo text, origem text, primeira_msg timestamptz, toque text, toque_em timestamptz, respondeu_toque boolean,
  pre_checkout_em timestamptz
)
LANGUAGE sql STABLE SET search_path TO 'whatsapp_hub', 'public', 'pg_temp' AS $$
  WITH w AS (
    SELECT d.id, d.org_id, d.contact_id, d.won_at, COALESCE(d.value, 0) AS value, COALESCE(NULLIF(btrim(ct.name), ''), d.title) AS cliente,
           ct.email AS c_email, ct.phone AS c_phone,
           COALESCE((SELECT string_agg(p.name, ' e ' ORDER BY p.name) FROM deal_products dp JOIN products p ON p.id = dp.product_id
                      WHERE dp.deal_id = d.id),
                    (SELECT e.product_name FROM hotmart_events e WHERE e.deal_id = d.id AND e.result IN ('venda', 'ja_registrada')
                      ORDER BY e.occurred_at LIMIT 1)) AS produtos,
           sale.payment_type AS pay, sale.origin_code AS code, sale.buyer_email AS b_email, sale.buyer_phone AS b_phone
      FROM deals d JOIN contacts ct ON ct.id = d.contact_id
      LEFT JOIN LATERAL (
        SELECT e.payment_type, e.buyer_email, e.buyer_phone,
               (SELECT x.origin_code FROM hotmart_events x WHERE x.deal_id = d.id AND x.result IN ('venda', 'ja_registrada')
                  AND x.origin_code IS NOT NULL ORDER BY x.occurred_at LIMIT 1) AS origin_code
          FROM hotmart_events e WHERE e.deal_id = d.id AND e.result IN ('venda', 'ja_registrada')
         ORDER BY e.occurred_at LIMIT 1
      ) sale ON true
     WHERE d.status = 'won' AND d.archived_at IS NULL AND d.won_at >= p_from AND d.won_at <= p_to
       AND NOT _contato_de_teste(d.org_id, ct.phone)
  ), pessoa AS (
    SELECT DISTINCT w.id, c2.id AS contact_id
      FROM w JOIN contacts c2 ON c2.org_id = w.org_id
     WHERE c2.id = w.contact_id
        OR (c2.email IS NOT NULL AND btrim(c2.email) <> '' AND lower(c2.email) IN (lower(w.c_email), lower(w.b_email)))
        OR (length(regexp_replace(COALESCE(c2.phone, ''), '\D', '', 'g')) >= 8
            AND right(regexp_replace(c2.phone, '\D', '', 'g'), 8) IN (
              NULLIF(right(regexp_replace(COALESCE(w.c_phone, ''), '\D', '', 'g'), 8), ''),
              NULLIF(right(regexp_replace(COALESCE(w.b_phone, ''), '\D', '', 'g'), 8), '')))
  ), msg AS (
    SELECT w.id, m.direction, m.sender_type, m.created_at, m.id AS message_id
      FROM w JOIN pessoa p ON p.id = w.id
      JOIN conversations c ON c.contact_id = p.contact_id JOIN messages m ON m.conversation_id = c.id
     WHERE m.created_at < w.won_at AND m.created_at > w.won_at - interval '30 days'
       AND NOT COALESCE(m.is_private_note, false)
  ), touch AS (
    SELECT DISTINCT ON (x.id) x.id, x.created_at, x.label
      FROM (
        SELECT msg.id, msg.created_at,
               CASE f.step WHEN 1 THEN '1º follow-up' WHEN 2 THEN '2º follow-up' WHEN 3 THEN '3º follow-up' ELSE 'Último aviso' END AS label
          FROM msg JOIN ai_follow_ups f ON f.message_id = msg.message_id
        UNION ALL
        SELECT msg.id, msg.created_at, 'Recuperação de carrinho'
          FROM msg JOIN ai_payment_touches t ON t.message_id = msg.message_id
      ) x
     ORDER BY x.id, x.created_at DESC
  ), s AS (
    SELECT w.*,
           EXISTS (SELECT 1 FROM msg WHERE msg.id = w.id AND msg.direction = 'inbound') AS wrote,
           EXISTS (SELECT 1 FROM msg WHERE msg.id = w.id AND msg.direction = 'outbound' AND msg.sender_type = 'ai') AS ai,
           EXISTS (SELECT 1 FROM msg WHERE msg.id = w.id AND msg.direction = 'outbound' AND msg.sender_type = 'ai'
                    AND msg.created_at > w.won_at - interval '7 days') AS ai_7d,
           (SELECT min(msg.created_at) FROM msg WHERE msg.id = w.id AND (msg.direction = 'inbound' OR msg.sender_type = 'ai')) AS first_at,
           (SELECT max(e.occurred_at) FROM hotmart_events e JOIN pessoa p ON p.contact_id = e.contact_id AND p.id = w.id
             WHERE e.event = 'PRE_CHECKOUT' AND e.occurred_at < w.won_at AND e.occurred_at > w.won_at - interval '24 hours') AS pre_at,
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
           WHEN s.ai_7d AND NOT s.wrote THEN 'so_recebeu'
           WHEN s.wrote THEN 'equipe'
           WHEN s.pre_at IS NOT NULL THEN 'pre_checkout'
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
         s.first_at, s.label, s.touch_at, s.answered, s.pre_at
    FROM s;
$$;
REVOKE ALL ON FUNCTION whatsapp_hub.sales_detail(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION whatsapp_hub.sales_detail(timestamptz, timestamptz) TO authenticated, service_role;
