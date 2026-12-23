-- ============================================================================
-- Números que dizem o que o nome promete, e cards com valor, produto e origem.
-- 1. Conversa conta quando a pessoa escreveu; quem só recebeu mensagem é separado.
-- 2. Primeira resposta: todas as conversas, com a IA na conta.
-- 3. Card de quem não concluiu ganha valor e origem; dia da venda no fuso de Brasília.
-- 4. Cliente ou lead segue as vendas da pessoa.
-- 5. Produto pode ficar fora do contato de pagamento sem deixar de ser reconhecido.
-- ============================================================================
SET search_path TO whatsapp_hub, public;

ALTER TABLE whatsapp_hub.products ADD COLUMN IF NOT EXISTS payment_contact boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION whatsapp_hub._preco_de_hoje(p_product uuid)
RETURNS numeric LANGUAGE sql STABLE SET search_path = whatsapp_hub, public, pg_temp AS $$
  SELECT CASE WHEN price_promo IS NOT NULL AND (price_full IS NULL OR price_promo < price_full)
                AND (promo_starts_at IS NULL OR promo_starts_at <= now()) AND (promo_ends_at IS NULL OR promo_ends_at >= now())
              THEN price_promo ELSE price_full END
    FROM products WHERE id = p_product
$$;

-- Código de origem da Hotmart no formato do site: fonte|meio|campanha|anúncio|termo.
-- Não troca a origem que o card já tem.
CREATE OR REPLACE FUNCTION whatsapp_hub._origem_do_aviso(p_deal uuid, p_code text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = whatsapp_hub, public, pg_temp AS $$
BEGIN
  IF p_code IS NULL OR position('|' IN p_code) = 0 THEN RETURN; END IF;
  UPDATE deals SET
    utm_source = lower(NULLIF(btrim(split_part(p_code, '|', 1)), '')), utm_medium = NULLIF(btrim(split_part(p_code, '|', 2)), ''),
    utm_campaign = NULLIF(btrim(split_part(p_code, '|', 3)), ''), utm_content = NULLIF(btrim(split_part(p_code, '|', 4)), ''),
    utm_term = NULLIF(btrim(split_part(p_code, '|', 5)), '')
   WHERE id = p_deal AND utm_source IS NULL AND btrim(split_part(p_code, '|', 1)) <> '';
END $$;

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
    WHEN e.event IN ('PRE_CHECKOUT', 'PURCHASE_OUT_OF_SHOPPING_CART', 'PURCHASE_BILLET_PRINTED', 'PURCHASE_CANCELED',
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

  -- O mesmo vale para quem preencheu o pré-checkout do site.
  IF v_contact IS NULL AND e.event <> 'PRE_CHECKOUT' AND e.site_code ~ '^pc-[0-9a-f]{12}$' THEN
    SELECT contact_id INTO v_contact FROM hotmart_events
     WHERE org_id = e.org_id AND event = 'PRE_CHECKOUT' AND site_code = e.site_code AND contact_id IS NOT NULL
     ORDER BY occurred_at DESC LIMIT 1;
    v_by_link := v_contact IS NOT NULL;
  END IF;

  IF v_kind = 'log' OR (v_kind = 'pending' AND COALESCE(e.recurrence, 1) > 1)
     OR (v_kind = 'refund' AND e.purchase_status = 'PARTIALLY_REFUNDED') THEN
    -- Parcela da 2ª em diante: a pessoa já é aluna, mesmo sem a venda aqui.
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
    VALUES (e.org_id, e.buyer_name, e.buyer_phone, e.buyer_email, CASE e.event WHEN 'PRE_CHECKOUT' THEN 'site' ELSE 'hotmart' END) RETURNING id INTO v_contact;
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
    -- Sem valor no card, entra o do aviso ou o preço de hoje do produto.
    UPDATE deals d SET value = COALESCE(e.amount, _preco_de_hoje(dp.product_id))
      FROM (SELECT (SELECT product_id FROM deal_products WHERE deal_id = v_deal ORDER BY product_id LIMIT 1) AS product_id) dp
     WHERE d.id = v_deal AND COALESCE(d.value, 0) = 0 AND COALESCE(e.amount, _preco_de_hoje(dp.product_id)) IS NOT NULL;
    v_result := 'pendente';
  END IF;

  PERFORM _origem_do_aviso(v_deal, e.origin_code);

  IF v_target IS NOT NULL AND v_target IS DISTINCT FROM v_from THEN
    INSERT INTO lead_stage_history (org_id, deal_id, from_stage_id, to_stage_id, moved_by, reason)
    VALUES (e.org_id, v_deal, v_from, v_target, 'hotmart',
            CASE v_kind WHEN 'sale' THEN 'Compra confirmada pela Hotmart' ELSE CASE e.event WHEN 'PRE_CHECKOUT' THEN 'Deixou o WhatsApp no site antes de abrir o pagamento' ELSE 'Abriu o pagamento na Hotmart e não concluiu' END END);
  END IF;
  UPDATE hotmart_events SET contact_id = v_contact, deal_id = v_deal, result = v_result WHERE id = e.id;
  RETURN v_result;
END $function$;

CREATE OR REPLACE FUNCTION whatsapp_hub._hotmart_close_deal(
  p_deal UUID, p_stage UUID, p_product UUID, p_value NUMERIC, p_currency TEXT, p_tx TEXT, p_at TIMESTAMPTZ
) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = whatsapp_hub, public, pg_temp
AS $$
BEGIN
  UPDATE deals SET status = 'open' WHERE id = p_deal AND status = 'won';
  IF p_product IS NOT NULL THEN
    DELETE FROM deal_products WHERE deal_id = p_deal AND product_id <> p_product;
    INSERT INTO deal_products (deal_id, product_id, value, quantity)
    VALUES (p_deal, p_product, p_value, 1)
    ON CONFLICT (deal_id, product_id) DO UPDATE SET value = EXCLUDED.value;
  END IF;
  UPDATE deals SET
    status = 'won', won_at = p_at, stage_id = COALESCE(p_stage, stage_id),
    value = COALESCE(p_value, value), currency = COALESCE(p_currency, currency),
    hotmart_transaction = p_tx, lead_type = 'Cliente', last_purchase_at = (p_at AT TIME ZONE 'America/Sao_Paulo')::date
  WHERE id = p_deal;
END $$;

CREATE OR REPLACE FUNCTION whatsapp_hub._deal_won_to_sales()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'whatsapp_hub', 'public', 'pg_temp'
AS $function$
DECLARE
  v_doc  TEXT;
  v_name TEXT;
  v_phone TEXT;
  v_date DATE := (COALESCE(NEW.won_at, now()) AT TIME ZONE 'America/Sao_Paulo')::date;
  DEFAULT_CYCLE_DAYS CONSTANT INT := 30;
BEGIN
  IF NEW.status <> 'won' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'won' THEN RETURN NEW; END IF;

  SELECT COALESCE(NULLIF(btrim(c.custom_fields ->> 'cnpj'), ''),
                  NULLIF(regexp_replace(COALESCE(c.phone, ''), '\D', '', 'g'), ''),
                  c.id::text),
         c.name, c.phone
  INTO v_doc, v_name, v_phone
  FROM whatsapp_hub.contacts c WHERE c.id = NEW.contact_id;

  INSERT INTO whatsapp_hub.sales_records
    (org_id, customer_name, customer_doc, customer_phone, product_name, quantity, amount, purchase_date, source_file)
  SELECT NEW.org_id, v_name, v_doc, v_phone, p.name, 1, NEW.value, v_date, 'crm:negocio_ganho'
  FROM whatsapp_hub.deal_products dp
  JOIN whatsapp_hub.products p ON p.id = dp.product_id
  WHERE dp.deal_id = NEW.id
  ON CONFLICT (org_id, customer_doc, product_name, purchase_date) DO NOTHING;

  IF NOT EXISTS (SELECT 1 FROM whatsapp_hub.deal_products dp WHERE dp.deal_id = NEW.id) THEN
    INSERT INTO whatsapp_hub.sales_records
      (org_id, customer_name, customer_doc, customer_phone, product_name, quantity, amount, purchase_date, source_file)
    VALUES (NEW.org_id, v_name, v_doc, v_phone, NEW.title, 1, NEW.value, v_date, 'crm:negocio_ganho')
    ON CONFLICT (org_id, customer_doc, product_name, purchase_date) DO NOTHING;
  END IF;

  INSERT INTO whatsapp_hub.repurchase_predictions
    (org_id, customer_doc, customer_phone, customer_name, product_name, avg_interval_days,
     purchase_count, last_purchase, predicted_next, status, updated_at)
  SELECT NEW.org_id, v_doc, COALESCE(v_phone, ''), v_name, p.name, DEFAULT_CYCLE_DAYS,
         1, v_date, v_date + DEFAULT_CYCLE_DAYS, 'pending', now()
  FROM whatsapp_hub.deal_products dp
  JOIN whatsapp_hub.products p ON p.id = dp.product_id
  WHERE dp.deal_id = NEW.id
  ON CONFLICT (org_id, customer_doc, product_name) DO UPDATE SET
    customer_phone = COALESCE(NULLIF(EXCLUDED.customer_phone, ''), whatsapp_hub.repurchase_predictions.customer_phone),
    customer_name  = COALESCE(EXCLUDED.customer_name, whatsapp_hub.repurchase_predictions.customer_name),
    last_purchase  = GREATEST(EXCLUDED.last_purchase, whatsapp_hub.repurchase_predictions.last_purchase),
    predicted_next = GREATEST(EXCLUDED.last_purchase, whatsapp_hub.repurchase_predictions.last_purchase)
                     + whatsapp_hub.repurchase_predictions.avg_interval_days,
    status = CASE WHEN EXCLUDED.last_purchase > whatsapp_hub.repurchase_predictions.last_purchase
                  THEN 'pending' ELSE whatsapp_hub.repurchase_predictions.status END,
    updated_at = now();

  IF NOT EXISTS (SELECT 1 FROM whatsapp_hub.deal_products dp WHERE dp.deal_id = NEW.id) THEN
    INSERT INTO whatsapp_hub.repurchase_predictions
      (org_id, customer_doc, customer_phone, customer_name, product_name, avg_interval_days,
       purchase_count, last_purchase, predicted_next, status, updated_at)
    VALUES (NEW.org_id, v_doc, COALESCE(v_phone, ''), v_name, NEW.title, DEFAULT_CYCLE_DAYS,
            1, v_date, v_date + DEFAULT_CYCLE_DAYS, 'pending', now())
    ON CONFLICT (org_id, customer_doc, product_name) DO UPDATE SET
      customer_phone = COALESCE(NULLIF(EXCLUDED.customer_phone, ''), whatsapp_hub.repurchase_predictions.customer_phone),
      customer_name  = COALESCE(EXCLUDED.customer_name, whatsapp_hub.repurchase_predictions.customer_name),
      last_purchase  = GREATEST(EXCLUDED.last_purchase, whatsapp_hub.repurchase_predictions.last_purchase),
      predicted_next = GREATEST(EXCLUDED.last_purchase, whatsapp_hub.repurchase_predictions.last_purchase)
                       + whatsapp_hub.repurchase_predictions.avg_interval_days,
      status = CASE WHEN EXCLUDED.last_purchase > whatsapp_hub.repurchase_predictions.last_purchase
                    THEN 'pending' ELSE whatsapp_hub.repurchase_predictions.status END,
      updated_at = now();
  END IF;

  UPDATE whatsapp_hub.contacts SET kind = 'cliente'
  WHERE id = NEW.contact_id AND kind IS NULL;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION whatsapp_hub._deal_unwon_cleanup()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'whatsapp_hub', 'public', 'pg_temp'
AS $function$
DECLARE
  v_doc  TEXT;
  v_date DATE := (OLD.won_at AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  IF NOT (OLD.status = 'won' AND NEW.status IS DISTINCT FROM 'won') THEN
    RETURN NEW;
  END IF;

  -- Sem outra venda fechada nem parcela em dia, a pessoa volta a ser lead.
  UPDATE whatsapp_hub.contacts c SET kind = NULL
   WHERE c.id = OLD.contact_id AND c.kind = 'cliente'
     AND NOT EXISTS (SELECT 1 FROM whatsapp_hub.deals d WHERE d.contact_id = c.id AND d.status = 'won')
     AND NOT EXISTS (SELECT 1 FROM whatsapp_hub.hotmart_events h WHERE h.contact_id = c.id AND h.recurrence > 1);

  SELECT COALESCE(NULLIF(btrim(c.custom_fields ->> 'cnpj'), ''),
                  NULLIF(regexp_replace(COALESCE(c.phone, ''), '\D', '', 'g'), ''),
                  c.id::text)
    INTO v_doc
    FROM whatsapp_hub.contacts c WHERE c.id = OLD.contact_id;

  IF v_doc IS NULL OR v_date IS NULL THEN
    RETURN NEW;
  END IF;

  DELETE FROM whatsapp_hub.sales_records sr
  USING whatsapp_hub.deal_products dp
  JOIN whatsapp_hub.products p ON p.id = dp.product_id
  WHERE dp.deal_id      = OLD.id
    AND sr.org_id       = OLD.org_id
    AND sr.source_file  = 'crm:negocio_ganho'
    AND sr.customer_doc = v_doc
    AND sr.product_name = p.name
    AND sr.purchase_date = v_date;

  DELETE FROM whatsapp_hub.sales_records sr
  WHERE sr.org_id       = OLD.org_id
    AND sr.source_file  = 'crm:negocio_ganho'
    AND sr.customer_doc = v_doc
    AND sr.product_name = OLD.title
    AND sr.purchase_date = v_date
    AND NOT EXISTS (SELECT 1 FROM whatsapp_hub.deal_products dp WHERE dp.deal_id = OLD.id);

  DELETE FROM whatsapp_hub.repurchase_predictions rp
  WHERE rp.org_id = OLD.org_id
    AND rp.customer_doc = v_doc
    AND NOT EXISTS (
      SELECT 1 FROM whatsapp_hub.sales_records sr
      WHERE sr.org_id = rp.org_id
        AND sr.customer_doc = rp.customer_doc
        AND sr.product_name = rp.product_name
    );

  RETURN NEW;
END;
$function$;

-- Cliente é quem tem venda fechada. Vale para o botão, o arrastar, o desfazer e a Hotmart.
CREATE OR REPLACE FUNCTION whatsapp_hub._deal_lead_type()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = whatsapp_hub, public, pg_temp AS $$
BEGIN
  IF NEW.status = 'won' THEN
    NEW.lead_type := 'Cliente';
  ELSIF TG_OP = 'UPDATE' AND OLD.status = 'won' THEN
    NEW.lead_type := CASE WHEN EXISTS (SELECT 1 FROM deals d WHERE d.contact_id = NEW.contact_id AND d.id <> NEW.id AND d.status = 'won')
                          THEN 'Cliente' ELSE 'Lead' END;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_deal_lead_type ON whatsapp_hub.deals;
CREATE TRIGGER trg_deal_lead_type BEFORE INSERT OR UPDATE OF status, lead_type ON whatsapp_hub.deals
  FOR EACH ROW EXECUTE FUNCTION whatsapp_hub._deal_lead_type();

-- Números da equipe e de teste ficam fora das contas de conversa.
CREATE OR REPLACE FUNCTION whatsapp_hub._contato_de_teste(p_org uuid, p_phone text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = whatsapp_hub, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM ai_agent_config a, unnest(a.test_allowlist) t
                  WHERE a.org_id = p_org AND p_phone IS NOT NULL AND length(regexp_replace(t, '\D', '', 'g')) >= 8
                    AND right(regexp_replace(t, '\D', '', 'g'), 8) = right(regexp_replace(p_phone, '\D', '', 'g'), 8))
$$;

DROP FUNCTION IF EXISTS whatsapp_hub.conversation_sales(timestamptz, timestamptz);
CREATE FUNCTION whatsapp_hub.conversation_sales(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (started bigint, bought bigint, only_called bigint, reply_count bigint, reply_avg_ms double precision)
LANGUAGE sql STABLE SET search_path TO 'whatsapp_hub', 'public', 'pg_temp' AS $$
  WITH c AS (
    SELECT c.id, c.contact_id,
           (SELECT min(m.created_at) FROM messages m WHERE m.conversation_id = c.id AND m.direction = 'inbound') AS wrote_at
      FROM conversations c JOIN contacts ct ON ct.id = c.contact_id
     WHERE c.created_at >= p_from AND c.created_at <= p_to AND NOT _contato_de_teste(c.org_id, ct.phone)
  ), r AS (
    SELECT c.*, (SELECT min(m.created_at) FROM messages m WHERE m.conversation_id = c.id AND m.direction = 'outbound'
                    AND NOT COALESCE(m.is_private_note, false) AND m.created_at > c.wrote_at) AS replied_at
      FROM c
  )
  SELECT count(*) FILTER (WHERE wrote_at IS NOT NULL),
         count(*) FILTER (WHERE wrote_at IS NOT NULL AND EXISTS (
           SELECT 1 FROM deals d WHERE d.contact_id = r.contact_id AND d.status = 'won' AND d.archived_at IS NULL AND d.won_at > r.wrote_at)),
         count(*) FILTER (WHERE wrote_at IS NULL),
         count(replied_at),
         (avg(extract(epoch FROM replied_at - wrote_at)) * 1000)::double precision
    FROM r;
$$;

CREATE OR REPLACE FUNCTION whatsapp_hub.conversation_close_time(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (sales bigint, avg_ms double precision)
LANGUAGE sql STABLE SET search_path TO 'whatsapp_hub', 'public', 'pg_temp' AS $$
  WITH won AS (
    SELECT d.won_at, d.contact_id,
           (SELECT max(a.won_at) FROM deals a
             WHERE a.contact_id = d.contact_id AND a.status = 'won' AND a.archived_at IS NULL AND a.won_at < d.won_at) AS previous
      FROM deals d JOIN contacts ct ON ct.id = d.contact_id
     WHERE d.status = 'won' AND d.archived_at IS NULL AND d.won_at >= p_from AND d.won_at <= p_to
       AND NOT _contato_de_teste(d.org_id, ct.phone)
  ), timed AS (
    SELECT w.won_at,
           (SELECT min(m.created_at) FROM conversations c JOIN messages m ON m.conversation_id = c.id
             WHERE c.contact_id = w.contact_id AND m.direction = 'inbound'
               AND m.created_at < w.won_at AND (w.previous IS NULL OR m.created_at > w.previous)) AS first_message
      FROM won w
  )
  SELECT count(first_message), (avg(extract(epoch FROM won_at - first_message)) * 1000)::double precision
    FROM timed WHERE first_message IS NOT NULL;
$$;

-- O que explica o total de vendas: desde quando há aviso da Hotmart e quanto é parcelado.
CREATE OR REPLACE FUNCTION whatsapp_hub.hotmart_summary(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (since timestamptz, installment_count bigint, installment_value numeric)
LANGUAGE sql STABLE SET search_path TO 'whatsapp_hub', 'public', 'pg_temp' AS $$
  SELECT (SELECT min(created_at) FROM hotmart_events), count(*), COALESCE(sum(d.value), 0)
    FROM deals d
   WHERE d.status = 'won' AND d.archived_at IS NULL AND d.won_at >= p_from AND d.won_at <= p_to
     AND EXISTS (SELECT 1 FROM hotmart_events h WHERE h.deal_id = d.id AND h.result = 'venda' AND h.payment_type = 'HOTMART_INSTALLMENTS');
$$;

REVOKE ALL ON FUNCTION whatsapp_hub.conversation_sales(timestamptz, timestamptz), whatsapp_hub.conversation_close_time(timestamptz, timestamptz),
  whatsapp_hub.hotmart_summary(timestamptz, timestamptz), whatsapp_hub._contato_de_teste(uuid, text), whatsapp_hub._preco_de_hoje(uuid),
  whatsapp_hub._origem_do_aviso(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION whatsapp_hub.conversation_sales(timestamptz, timestamptz), whatsapp_hub.conversation_close_time(timestamptz, timestamptz),
  whatsapp_hub.hotmart_summary(timestamptz, timestamptz), whatsapp_hub._contato_de_teste(uuid, text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION whatsapp_hub._preco_de_hoje(uuid), whatsapp_hub._origem_do_aviso(uuid, text) FROM authenticated;

-- O que já está gravado ------------------------------------------------------
UPDATE deals d SET lost_reason = h.reason
  FROM (SELECT DISTINCT ON (h.deal_id) h.deal_id, h.reason FROM lead_stage_history h JOIN stages s ON s.id = h.to_stage_id AND s.is_lost
         WHERE h.moved_by = 'ia' AND h.reason IS NOT NULL ORDER BY h.deal_id, h.created_at DESC) h
 WHERE d.id = h.deal_id AND d.status = 'lost' AND d.lost_reason IS NULL;

UPDATE deals d SET value = x.v FROM (
  SELECT d.id, COALESCE((SELECT h.amount FROM hotmart_events h WHERE h.deal_id = d.id AND h.amount > 0 ORDER BY h.occurred_at DESC LIMIT 1),
                        (SELECT _preco_de_hoje(dp.product_id) FROM deal_products dp WHERE dp.deal_id = d.id LIMIT 1)) AS v
    FROM deals d WHERE d.status = 'open' AND COALESCE(d.value, 0) = 0) x
 WHERE d.id = x.id AND x.v IS NOT NULL;

UPDATE contacts c SET kind = 'cliente' WHERE c.kind IS NULL AND (
  EXISTS (SELECT 1 FROM hotmart_events h WHERE h.contact_id = c.id AND h.recurrence > 1)
  OR EXISTS (SELECT 1 FROM deals d WHERE d.contact_id = c.id AND d.status = 'won'));

UPDATE deals SET last_purchase_at = (won_at AT TIME ZONE 'America/Sao_Paulo')::date
 WHERE status = 'won' AND hotmart_transaction IS NOT NULL AND last_purchase_at IS DISTINCT FROM (won_at AT TIME ZONE 'America/Sao_Paulo')::date;

SELECT _origem_do_aviso(h.deal_id, h.origin_code) FROM (
  SELECT DISTINCT ON (deal_id) deal_id, origin_code FROM hotmart_events
   WHERE deal_id IS NOT NULL AND origin_code LIKE '%|%' ORDER BY deal_id, (result = 'venda') DESC, occurred_at DESC) h;
