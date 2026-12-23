-- ============================================================================
-- Vendas da Eduzz, no mesmo caminho das vendas da Hotmart.
--
-- A função eduzz-webhook traduz o aviso da Eduzz para os nomes que o funil já conhece
-- e grava em hotmart_events, que passa a guardar os avisos das duas lojas. O que é da
-- Eduzz tem "eduzz:" na frente do id do aviso, da fatura e do produto. products.hotmart_ids
-- guarda os números das duas, e hotmart_link_product serve para as duas.
-- ============================================================================
SET search_path TO whatsapp_hub, public;

ALTER TABLE whatsapp_hub.hotmart_events
  ADD COLUMN IF NOT EXISTS contract_id TEXT,                              -- assinatura da Eduzz
  ADD COLUMN IF NOT EXISTS extra_items JSONB NOT NULL DEFAULT '[]'::jsonb; -- order bump: [{product_id, value}]
CREATE INDEX IF NOT EXISTS hotmart_events_contract_idx ON whatsapp_hub.hotmart_events (org_id, contract_id) WHERE contract_id IS NOT NULL;

ALTER TABLE whatsapp_hub.lead_stage_history DROP CONSTRAINT IF EXISTS lead_stage_history_moved_by_check;
ALTER TABLE whatsapp_hub.lead_stage_history ADD CONSTRAINT lead_stage_history_moved_by_check
  CHECK (moved_by IN ('ia', 'humano', 'hotmart', 'eduzz'));

-- Igual à de 20261219260000_numeros_e_cards.sql, com o nome da loja certa e o order bump.
CREATE OR REPLACE FUNCTION whatsapp_hub.hotmart_apply(p_event uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'whatsapp_hub', 'public', 'pg_temp'
AS $function$
DECLARE
  e          hotmart_events%ROWTYPE;
  v_contact  UUID;
  v_deal     UUID;
  v_from     UUID;
  v_pipeline UUID;
  v_first    UUID;
  v_last     UUID;
  v_won      UUID;
  v_lost     UUID;
  v_target   UUID;
  v_phones   TEXT[];
  v_digits   TEXT;
  v_kind     TEXT;
  v_result   TEXT;
  v_by_link  BOOLEAN := false;
  v_loja     TEXT;
  v_autor    TEXT;
BEGIN
  SELECT * INTO e FROM hotmart_events WHERE id = p_event FOR UPDATE;
  IF e.id IS NULL THEN RETURN NULL; END IF;
  IF e.result IS NOT NULL THEN RETURN e.result; END IF;
  v_autor := CASE WHEN e.event_id LIKE 'eduzz:%' THEN 'eduzz' ELSE 'hotmart' END;
  v_loja := initcap(v_autor);
  -- Aprovada e completa da mesma compra podem chegar juntas.
  PERFORM pg_advisory_xact_lock(hashtext('hotmart_apply'), hashtext(e.org_id::text));

  v_kind := CASE
    WHEN e.event IN ('PURCHASE_APPROVED', 'PURCHASE_COMPLETE') THEN 'sale'
    WHEN e.event IN ('PURCHASE_REFUNDED', 'PURCHASE_CHARGEBACK') THEN 'refund'
    WHEN e.event IN ('PRE_CHECKOUT', 'PURCHASE_OUT_OF_SHOPPING_CART', 'PURCHASE_BILLET_PRINTED', 'PURCHASE_CANCELED',
                     'PURCHASE_EXPIRED', 'PURCHASE_DELAYED') THEN 'pending'
    ELSE 'log' END;

  -- O botão de teste da Hotmart e o da Eduzz mandam um comprador fictício.
  IF e.buyer_email ~* '@example\.(com|org|net)$' OR e.buyer_email ~* '^testecomprador'
     OR e.product_name ~* '^produto test postback' THEN
    UPDATE hotmart_events SET result = 'teste' WHERE id = e.id;
    RETURN 'teste';
  END IF;

  -- Contato: telefone com e sem o nono dígito, depois e-mail.
  IF e.buyer_phone IS NOT NULL THEN
    v_digits := regexp_replace(e.buyer_phone, '\D', '', 'g');
    v_phones := ARRAY['+' || v_digits];
    IF v_digits ~ '^55[1-9][1-9]9\d{8}$' THEN
      v_phones := v_phones || ('+' || left(v_digits, 4) || right(v_digits, 8));
    ELSIF v_digits ~ '^55[1-9][1-9][6-9]\d{7}$' THEN
      v_phones := v_phones || ('+' || left(v_digits, 4) || '9' || right(v_digits, 8));
    END IF;
    SELECT id INTO v_contact FROM contacts
     WHERE org_id = e.org_id AND phone = ANY (v_phones) ORDER BY created_at LIMIT 1;
  END IF;
  IF v_contact IS NULL AND e.buyer_email IS NOT NULL THEN
    SELECT id INTO v_contact FROM contacts
     WHERE org_id = e.org_id AND lower(email) = lower(e.buyer_email) ORDER BY created_at LIMIT 1;
  END IF;

  -- Pagou com outro telefone e outro e-mail: o código do link diz a conversa.
  IF v_contact IS NULL AND e.origin_code ~ '^wa-[0-9a-f]{12}$' THEN
    SELECT contact_id INTO v_contact FROM conversations
     WHERE org_id = e.org_id AND left(replace(id::text, '-', ''), 12) = substr(e.origin_code, 4) LIMIT 1;
    v_by_link := v_contact IS NOT NULL;
  END IF;

  -- O mesmo vale para quem preencheu o pré-checkout do site.
  IF v_contact IS NULL AND e.event <> 'PRE_CHECKOUT' AND e.site_code ~ '^pc-[0-9a-f]{12}$' THEN
    SELECT contact_id INTO v_contact FROM hotmart_events
     WHERE org_id = e.org_id AND event = 'PRE_CHECKOUT' AND site_code = e.site_code AND contact_id IS NOT NULL
     ORDER BY occurred_at DESC LIMIT 1;
    v_by_link := v_contact IS NOT NULL;
  END IF;

  IF v_kind = 'log' OR (v_kind = 'pending' AND COALESCE(e.recurrence, 1) > 1)
     OR (v_kind = 'refund' AND e.purchase_status = 'PARTIALLY_REFUNDED') THEN
    -- Parcela da 2ª em diante: a pessoa já é cliente, mesmo sem a venda aqui.
    IF COALESCE(e.recurrence, 1) > 1 AND v_contact IS NOT NULL THEN
      UPDATE contacts SET kind = 'cliente' WHERE id = v_contact AND kind IS NULL;
    END IF;
    UPDATE hotmart_events SET contact_id = v_contact, result = 'registrado' WHERE id = e.id;
    RETURN 'registrado';
  END IF;

  IF v_kind = 'refund' THEN
    SELECT id, stage_id, pipeline_id INTO v_deal, v_from, v_pipeline FROM deals
     WHERE org_id = e.org_id AND hotmart_transaction = e.transaction;
    IF v_deal IS NULL THEN
      v_result := 'reembolso_sem_venda';
    ELSE
      SELECT contact_id INTO v_contact FROM deals WHERE id = v_deal;
      SELECT id INTO v_lost FROM stages WHERE pipeline_id = v_pipeline AND is_lost ORDER BY position LIMIT 1;
      UPDATE deals SET status = 'lost', stage_id = COALESCE(v_lost, stage_id), lead_type = 'Lead',
             lost_reason = CASE e.event WHEN 'PURCHASE_CHARGEBACK' THEN 'Compra contestada no cartão' ELSE 'Reembolso na ' || v_loja END
       WHERE id = v_deal AND status <> 'lost';
      IF FOUND AND v_lost IS NOT NULL THEN
        INSERT INTO lead_stage_history (org_id, deal_id, from_stage_id, to_stage_id, moved_by, reason)
        VALUES (e.org_id, v_deal, v_from, v_lost, v_autor, 'Reembolso ou contestação na ' || v_loja);
      END IF;
      UPDATE contacts SET kind = NULL WHERE id = v_contact AND kind = 'cliente'
        AND NOT EXISTS (SELECT 1 FROM deals WHERE contact_id = v_contact AND status = 'won');
      v_result := 'reembolso';
    END IF;
    UPDATE hotmart_events SET contact_id = v_contact, deal_id = v_deal, result = v_result WHERE id = e.id;
    RETURN v_result;
  END IF;

  IF v_kind = 'sale' THEN
    SELECT id INTO v_deal FROM deals
     WHERE org_id = e.org_id AND hotmart_transaction = e.transaction;
    IF v_deal IS NOT NULL THEN
      SELECT contact_id INTO v_contact FROM deals WHERE id = v_deal;
      UPDATE hotmart_events SET contact_id = v_contact, deal_id = v_deal, result = 'ja_registrada' WHERE id = e.id;
      RETURN 'ja_registrada';
    END IF;
    IF e.transaction IS NULL OR EXISTS (
      SELECT 1 FROM hotmart_events r WHERE r.org_id = e.org_id AND r.transaction = e.transaction
        AND r.event IN ('PURCHASE_REFUNDED', 'PURCHASE_CHARGEBACK') AND COALESCE(r.purchase_status, '') <> 'PARTIALLY_REFUNDED'
    ) OR COALESCE(e.recurrence, 1) > 1 THEN
      UPDATE hotmart_events SET contact_id = v_contact, result = 'registrado' WHERE id = e.id;
      RETURN 'registrado';
    END IF;
  END IF;

  IF v_contact IS NULL THEN
    IF e.buyer_phone IS NULL AND e.buyer_email IS NULL THEN
      UPDATE hotmart_events SET result = 'sem_contato' WHERE id = e.id;
      RETURN 'sem_contato';
    END IF;
    INSERT INTO contacts (org_id, name, phone, email, source)
    VALUES (e.org_id, e.buyer_name, e.buyer_phone, e.buyer_email, CASE e.event WHEN 'PRE_CHECKOUT' THEN 'site' ELSE v_autor END) RETURNING id INTO v_contact;
  ELSIF NOT v_by_link THEN -- os dados de outra pessoa não entram na ficha
    UPDATE contacts SET email = COALESCE(NULLIF(btrim(email), ''), e.buyer_email),
                        name  = COALESCE(NULLIF(btrim(name), ''), e.buyer_name)
     WHERE id = v_contact;
  END IF;

  -- Desistência de um produto que a pessoa já comprou não reabre a venda.
  IF v_kind = 'pending' AND EXISTS (
    SELECT 1 FROM hotmart_events s WHERE s.org_id = e.org_id AND s.contact_id = v_contact
      AND s.event IN ('PURCHASE_APPROVED', 'PURCHASE_COMPLETE') AND s.hotmart_product_id = e.hotmart_product_id
  ) THEN
    UPDATE hotmart_events SET contact_id = v_contact, result = 'ja_comprou' WHERE id = e.id;
    RETURN 'ja_comprou';
  END IF;

  SELECT d.id, d.stage_id, d.pipeline_id INTO v_deal, v_from, v_pipeline
    FROM deals d JOIN pipelines p ON p.id = d.pipeline_id
   WHERE d.org_id = e.org_id AND d.contact_id = v_contact AND d.status = 'open'
     AND d.archived_at IS NULL AND p.kind = 'comercial'
   ORDER BY p.is_default DESC, d.created_at DESC LIMIT 1;

  -- Card que a conversa já tinha fechado ("paguei") e a loja confirma agora.
  IF v_deal IS NULL AND v_kind = 'sale' THEN
    SELECT d.id, d.stage_id, d.pipeline_id INTO v_deal, v_from, v_pipeline
      FROM deals d JOIN pipelines p ON p.id = d.pipeline_id
     WHERE d.org_id = e.org_id AND d.contact_id = v_contact AND d.status = 'won'
       AND d.hotmart_transaction IS NULL AND d.archived_at IS NULL AND p.kind = 'comercial'
       AND d.won_at > e.occurred_at - interval '7 days'
     ORDER BY d.won_at DESC LIMIT 1;
  END IF;

  IF v_pipeline IS NULL THEN
    SELECT id INTO v_pipeline FROM pipelines WHERE org_id = e.org_id AND kind = 'comercial'
     ORDER BY is_default DESC, position, created_at LIMIT 1;
  END IF;
  IF v_pipeline IS NULL THEN
    UPDATE hotmart_events SET contact_id = v_contact, result = 'sem_funil' WHERE id = e.id;
    RETURN 'sem_funil';
  END IF;
  SELECT id INTO v_first FROM stages WHERE pipeline_id = v_pipeline AND NOT is_won AND NOT is_lost ORDER BY position LIMIT 1;
  SELECT id INTO v_last  FROM stages WHERE pipeline_id = v_pipeline AND NOT is_won AND NOT is_lost ORDER BY position DESC LIMIT 1;
  SELECT id INTO v_won   FROM stages WHERE pipeline_id = v_pipeline AND is_won ORDER BY position LIMIT 1;

  IF v_deal IS NULL THEN
    INSERT INTO deals (org_id, contact_id, pipeline_id, stage_id, title, status, attribution_method, origin_channel)
    SELECT e.org_id, v_contact, v_pipeline, v_first,
           COALESCE(NULLIF(btrim(c.name), ''), c.phone, c.email, 'Compra na ' || v_loja), 'open', 'manual', v_autor
      FROM contacts c WHERE c.id = v_contact
    RETURNING id INTO v_deal;
    v_from := v_first;
  END IF;

  IF v_kind = 'sale' THEN
    PERFORM _hotmart_close_deal(v_deal, v_won, e.product_id, e.amount, e.currency, e.transaction, e.occurred_at);
    -- Order bump na mesma fatura: entra no card com o próprio valor, tirado do principal.
    IF jsonb_array_length(e.extra_items) > 0 THEN
      INSERT INTO deal_products (deal_id, product_id, value, quantity)
      SELECT v_deal, (x->>'product_id')::uuid, sum((x->>'value')::numeric), 1 FROM jsonb_array_elements(e.extra_items) x GROUP BY 2
      ON CONFLICT (deal_id, product_id) DO UPDATE SET value = EXCLUDED.value;
      UPDATE deal_products SET value = GREATEST(e.amount - (SELECT COALESCE(sum((x->>'value')::numeric), 0) FROM jsonb_array_elements(e.extra_items) x), 0)
       WHERE deal_id = v_deal AND product_id = e.product_id AND e.amount IS NOT NULL;
    END IF;
    v_target := v_won;
    v_result := 'venda';
  ELSE
    -- Quem chegou na tela de pagamento está na última etapa antes de fechar.
    v_target := v_last;
    UPDATE deals SET stage_id = v_last WHERE id = v_deal AND stage_id IS DISTINCT FROM v_last;
    IF e.product_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM deal_products WHERE deal_id = v_deal) THEN
      INSERT INTO deal_products (deal_id, product_id, value, quantity) VALUES (v_deal, e.product_id, e.amount, 1);
    END IF;
    -- Sem valor no card, entra o do aviso ou o preço de hoje do produto.
    UPDATE deals d SET value = COALESCE(e.amount, _preco_de_hoje(dp.product_id))
      FROM (SELECT (SELECT product_id FROM deal_products WHERE deal_id = v_deal ORDER BY product_id LIMIT 1) AS product_id) dp
     WHERE d.id = v_deal AND COALESCE(d.value, 0) = 0 AND COALESCE(e.amount, _preco_de_hoje(dp.product_id)) IS NOT NULL;
    v_result := 'pendente';
  END IF;

  PERFORM _origem_do_aviso(v_deal, e.origin_code);

  IF v_target IS NOT NULL AND v_target IS DISTINCT FROM v_from THEN
    INSERT INTO lead_stage_history (org_id, deal_id, from_stage_id, to_stage_id, moved_by, reason)
    VALUES (e.org_id, v_deal, v_from, v_target, v_autor,
            CASE v_kind WHEN 'sale' THEN 'Compra confirmada pela ' || v_loja ELSE CASE e.event WHEN 'PRE_CHECKOUT' THEN 'Deixou o WhatsApp no site antes de abrir o pagamento' ELSE 'Abriu o pagamento na ' || v_loja || ' e não concluiu' END END);
  END IF;
  UPDATE hotmart_events SET contact_id = v_contact, deal_id = v_deal, result = v_result WHERE id = e.id;
  RETURN v_result;
END $function$;
REVOKE ALL ON FUNCTION whatsapp_hub.hotmart_apply(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION whatsapp_hub.hotmart_apply(UUID) TO service_role;

-- Igual à de 20261220140000_funil_da_conversa.sql, reconhecendo também o link da Eduzz.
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
             AND m.direction = 'outbound' AND m.created_at >= c.wrote_at AND m.content ~ '(pay\.hotmart|(chk|sun)\.eduzz)\.com/') AS link_at,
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
