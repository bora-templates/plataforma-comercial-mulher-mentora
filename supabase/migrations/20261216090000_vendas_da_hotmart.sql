-- ============================================================================
-- Vendas da Hotmart no funil.
--
-- A função hotmart-webhook grava cada aviso em hotmart_events e chama
-- hotmart_apply, que acha ou cria o contato, move o card e registra a venda.
-- O aviso fica gravado antes de ser aplicado: se algo falhar, ele pode ser
-- aplicado de novo sem depender de a Hotmart reenviar.
--
-- Não guardamos CPF, endereço nem código de pagamento.
-- ============================================================================
SET search_path TO whatsapp_hub, public;

ALTER TABLE whatsapp_hub.products
  ADD COLUMN IF NOT EXISTS hotmart_ids TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE whatsapp_hub.deals
  ADD COLUMN IF NOT EXISTS hotmart_transaction TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS deals_org_hotmart_transaction_key
  ON whatsapp_hub.deals (org_id, hotmart_transaction) WHERE hotmart_transaction IS NOT NULL;

CREATE TABLE IF NOT EXISTS whatsapp_hub.hotmart_events (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             UUID NOT NULL REFERENCES whatsapp_hub.organizations(id) ON DELETE CASCADE,
  event_id           TEXT NOT NULL,
  event              TEXT NOT NULL,
  purchase_status    TEXT,
  transaction        TEXT,
  occurred_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  buyer_name         TEXT,
  buyer_email        TEXT,
  buyer_phone        TEXT,
  hotmart_product_id TEXT,
  product_name       TEXT,
  offer_code         TEXT,
  coupon             TEXT,
  amount             NUMERIC(12,2),
  currency           TEXT,
  payment_type       TEXT,
  recurrence         INT,
  product_id         UUID REFERENCES whatsapp_hub.products(id) ON DELETE SET NULL,
  contact_id         UUID REFERENCES whatsapp_hub.contacts(id) ON DELETE SET NULL,
  deal_id            UUID REFERENCES whatsapp_hub.deals(id) ON DELETE SET NULL,
  result             TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, event_id)
);
CREATE INDEX IF NOT EXISTS hotmart_events_org_created_idx ON whatsapp_hub.hotmart_events (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS hotmart_events_contact_idx ON whatsapp_hub.hotmart_events (contact_id);
CREATE INDEX IF NOT EXISTS hotmart_events_transaction_idx ON whatsapp_hub.hotmart_events (org_id, transaction);

-- A equipe lê; quem escreve é só o servidor.
ALTER TABLE whatsapp_hub.hotmart_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS hotmart_events_select ON whatsapp_hub.hotmart_events;
CREATE POLICY hotmart_events_select ON whatsapp_hub.hotmart_events FOR SELECT TO authenticated
  USING (org_id = whatsapp_hub.current_org_id() AND whatsapp_hub.current_org_active());
REVOKE ALL ON whatsapp_hub.hotmart_events FROM anon, authenticated;
GRANT SELECT ON whatsapp_hub.hotmart_events TO authenticated;
GRANT ALL ON whatsapp_hub.hotmart_events TO service_role;

-- O histórico do card passa a aceitar a Hotmart como autora do movimento.
ALTER TABLE whatsapp_hub.lead_stage_history DROP CONSTRAINT IF EXISTS lead_stage_history_moved_by_check;
ALTER TABLE whatsapp_hub.lead_stage_history ADD CONSTRAINT lead_stage_history_moved_by_check
  CHECK (moved_by IN ('ia', 'humano', 'hotmart'));

-- Fecha o card como venda. Um card que já estava ganho volta a aberto antes, para
-- a venda registrada sair com o curso e o valor da Hotmart e não em dobro.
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
    hotmart_transaction = p_tx, lead_type = 'Cliente', last_purchase_at = p_at::date
  WHERE id = p_deal;
END $$;

CREATE OR REPLACE FUNCTION whatsapp_hub.hotmart_apply(p_event UUID)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = whatsapp_hub, public, pg_temp
AS $$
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
  IF e.buyer_email ~* '@example\.(com|org|net)$' OR e.buyer_email ~* '^testecomprador' THEN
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

  IF v_kind = 'log' OR (v_kind = 'refund' AND e.purchase_status = 'PARTIALLY_REFUNDED') THEN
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
  ELSE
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
END $$;

-- Liga um produto da Hotmart a um curso do catálogo e corrige as vendas que já
-- chegaram sem curso. Daí em diante o reconhecimento é automático.
CREATE OR REPLACE FUNCTION whatsapp_hub.hotmart_link_product(p_hotmart_id TEXT, p_product UUID)
RETURNS INT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = whatsapp_hub, public, pg_temp
AS $$
DECLARE
  v_org UUID := current_org_id();
  r     RECORD;
  n     INT := 0;
BEGIN
  IF current_user_role() IS DISTINCT FROM 'admin' OR NOT current_org_active()
     OR COALESCE(btrim(p_hotmart_id), '') = ''
     OR NOT EXISTS (SELECT 1 FROM products WHERE id = p_product AND org_id = v_org) THEN
    RAISE EXCEPTION 'Sem permissão para ligar este curso.';
  END IF;
  UPDATE products SET hotmart_ids = array_remove(hotmart_ids, p_hotmart_id)
   WHERE org_id = v_org AND id <> p_product AND p_hotmart_id = ANY (hotmart_ids);
  UPDATE products SET hotmart_ids = hotmart_ids || p_hotmart_id
   WHERE id = p_product AND NOT p_hotmart_id = ANY (hotmart_ids);
  UPDATE hotmart_events SET product_id = p_product WHERE org_id = v_org AND hotmart_product_id = p_hotmart_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  FOR r IN SELECT DISTINCT ON (d.id) d.id, d.stage_id, d.value, d.currency, d.hotmart_transaction, d.won_at
             FROM hotmart_events h JOIN deals d ON d.id = h.deal_id
            WHERE h.org_id = v_org AND h.hotmart_product_id = p_hotmart_id AND h.result = 'venda'
              AND d.status = 'won' AND d.hotmart_transaction = h.transaction
  LOOP
    PERFORM _hotmart_close_deal(r.id, r.stage_id, p_product, r.value, r.currency, r.hotmart_transaction, r.won_at);
  END LOOP;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION whatsapp_hub._hotmart_close_deal(UUID, UUID, UUID, NUMERIC, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION whatsapp_hub.hotmart_apply(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION whatsapp_hub.hotmart_apply(UUID) TO service_role;
REVOKE ALL ON FUNCTION whatsapp_hub.hotmart_link_product(TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION whatsapp_hub.hotmart_link_product(TEXT, UUID) TO authenticated;
