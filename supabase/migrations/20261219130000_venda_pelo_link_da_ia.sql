-- A venda que saiu do link mandado pela IA. O link leva o código da conversa no
-- `sck`, e a Hotmart devolve esse código no aviso da compra.
ALTER TABLE whatsapp_hub.hotmart_events ADD COLUMN IF NOT EXISTS origin_code TEXT;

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
BEGIN
  SELECT * INTO e FROM hotmart_events WHERE id = p_event FOR UPDATE;
  IF e.id IS NULL THEN RETURN NULL; END IF;
  IF e.result IS NOT NULL THEN RETURN e.result; END IF;
  -- Aprovada e completa da mesma compra podem chegar juntas.
  PERFORM pg_advisory_xact_lock(hashtext('hotmart_apply'), hashtext(e.org_id::text));

  v_kind := CASE
    WHEN e.event IN ('PURCHASE_APPROVED', 'PURCHASE_COMPLETE') THEN 'sale'
    WHEN e.event IN ('PURCHASE_REFUNDED', 'PURCHASE_CHARGEBACK') THEN 'refund'
    WHEN e.event IN ('PURCHASE_OUT_OF_SHOPPING_CART', 'PURCHASE_BILLET_PRINTED', 'PURCHASE_CANCELED',
                     'PURCHASE_EXPIRED', 'PURCHASE_DELAYED') THEN 'pending'
    ELSE 'log' END;

  -- O botão de teste da Hotmart manda um comprador fictício.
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

  IF v_kind = 'log' OR (v_kind = 'pending' AND COALESCE(e.recurrence, 1) > 1)
     OR (v_kind = 'refund' AND e.purchase_status = 'PARTIALLY_REFUNDED') THEN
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
             lost_reason = CASE e.event WHEN 'PURCHASE_CHARGEBACK' THEN 'Compra contestada no cartão' ELSE 'Reembolso na Hotmart' END
       WHERE id = v_deal AND status <> 'lost';
      IF FOUND AND v_lost IS NOT NULL THEN
        INSERT INTO lead_stage_history (org_id, deal_id, from_stage_id, to_stage_id, moved_by, reason)
        VALUES (e.org_id, v_deal, v_from, v_lost, 'hotmart', 'Reembolso ou contestação na Hotmart');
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
    VALUES (e.org_id, e.buyer_name, e.buyer_phone, e.buyer_email, 'hotmart') RETURNING id INTO v_contact;
  ELSIF NOT v_by_link THEN -- os dados de outra pessoa não entram na ficha
    UPDATE contacts SET email = COALESCE(NULLIF(btrim(email), ''), e.buyer_email),
                        name  = COALESCE(NULLIF(btrim(name), ''), e.buyer_name)
     WHERE id = v_contact;
  END IF;

  -- Desistência de um curso que a pessoa já comprou não reabre a venda.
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

  -- Card que a conversa já tinha fechado ("paguei") e a Hotmart confirma agora.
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
           COALESCE(NULLIF(btrim(c.name), ''), c.phone, c.email, 'Compra na Hotmart'), 'open', 'manual', 'hotmart'
      FROM contacts c WHERE c.id = v_contact
    RETURNING id INTO v_deal;
    v_from := v_first;
  END IF;

  IF v_kind = 'sale' THEN
    PERFORM _hotmart_close_deal(v_deal, v_won, e.product_id, e.amount, e.currency, e.transaction, e.occurred_at);
    v_target := v_won;
    v_result := 'venda';
  ELSE
    -- Quem chegou na tela de pagamento está na última etapa antes de fechar.
    v_target := v_last;
    UPDATE deals SET stage_id = v_last WHERE id = v_deal AND stage_id IS DISTINCT FROM v_last;
    IF e.product_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM deal_products WHERE deal_id = v_deal) THEN
      INSERT INTO deal_products (deal_id, product_id, value, quantity) VALUES (v_deal, e.product_id, e.amount, 1);
    END IF;
    v_result := 'pendente';
  END IF;

  IF v_target IS NOT NULL AND v_target IS DISTINCT FROM v_from THEN
    INSERT INTO lead_stage_history (org_id, deal_id, from_stage_id, to_stage_id, moved_by, reason)
    VALUES (e.org_id, v_deal, v_from, v_target, 'hotmart',
            CASE v_kind WHEN 'sale' THEN 'Compra confirmada pela Hotmart' ELSE 'Abriu o pagamento na Hotmart e não concluiu' END);
  END IF;
  UPDATE hotmart_events SET contact_id = v_contact, deal_id = v_deal, result = v_result WHERE id = e.id;
  RETURN v_result;
END $function$;

-- Vendas da IA no período: pelo link dela e, separado, de quem já tinha recebido
-- mensagem dela e comprou por outro caminho. Reembolso sai da conta.
CREATE OR REPLACE FUNCTION whatsapp_hub.ai_sales(p_from timestamptz, p_to timestamptz)
 RETURNS TABLE (link_count bigint, link_value numeric, talk_count bigint, talk_value numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'whatsapp_hub', 'public', 'pg_temp'
AS $function$
  WITH won AS (
    SELECT d.value,
           EXISTS (SELECT 1 FROM hotmart_events e WHERE e.deal_id = d.id AND e.result IN ('venda', 'ja_registrada')
                     AND e.origin_code LIKE 'wa-%') AS by_link,
           EXISTS (SELECT 1 FROM conversations c JOIN messages m ON m.conversation_id = c.id
                    WHERE c.contact_id = d.contact_id AND m.sender_type = 'ai' AND m.direction = 'outbound'
                      AND m.created_at < d.won_at AND m.created_at > d.won_at - interval '30 days') AS talked
      FROM deals d
     WHERE d.status = 'won' AND d.hotmart_transaction IS NOT NULL AND d.archived_at IS NULL
       AND d.won_at >= p_from AND d.won_at <= p_to
  )
  SELECT count(*) FILTER (WHERE by_link), COALESCE(sum(value) FILTER (WHERE by_link), 0),
         count(*) FILTER (WHERE talked AND NOT by_link), COALESCE(sum(value) FILTER (WHERE talked AND NOT by_link), 0)
    FROM won;
$function$;
REVOKE ALL ON FUNCTION whatsapp_hub.ai_sales(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION whatsapp_hub.ai_sales(timestamptz, timestamptz) TO authenticated, service_role;
