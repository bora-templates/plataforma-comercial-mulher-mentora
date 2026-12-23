-- ============================================================================
-- Catálogo de venda da IA + espera para juntar mensagens seguidas.
--
-- products ganha preço, promoção com começo e fim, cupom e links de pagamento.
-- A IA lê o catálogo pela variável {catalogo} do prompt e o código monta o link
-- com o cupom do momento (supabase/functions/_shared/sales-catalog.ts).
--
-- ai_agent_config.reply_delay_seconds é quanto a IA espera depois da última
-- mensagem do contato antes de responder. 0 responde na hora, como antes.
-- ============================================================================
SET search_path TO whatsapp_hub, public;

ALTER TABLE whatsapp_hub.products
  ADD COLUMN IF NOT EXISTS code               TEXT,
  ADD COLUMN IF NOT EXISTS category           TEXT,
  ADD COLUMN IF NOT EXISTS audience           TEXT,
  ADD COLUMN IF NOT EXISTS price_full         NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS price_promo        NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS promo_name         TEXT,
  ADD COLUMN IF NOT EXISTS promo_coupon       TEXT,
  ADD COLUMN IF NOT EXISTS promo_starts_at    TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS promo_ends_at      TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS installments       INT DEFAULT 12,
  ADD COLUMN IF NOT EXISTS installment_factor NUMERIC(8,6) DEFAULT 0.0998,
  ADD COLUMN IF NOT EXISTS checkout_url       TEXT,
  ADD COLUMN IF NOT EXISTS checkout_url_alt   TEXT,
  ADD COLUMN IF NOT EXISTS page_url           TEXT,
  ADD COLUMN IF NOT EXISTS is_active          BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS position           INT NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS products_org_code_key
  ON whatsapp_hub.products (org_id, lower(code)) WHERE code IS NOT NULL;

ALTER TABLE whatsapp_hub.products DROP CONSTRAINT IF EXISTS products_sales_values_chk;
ALTER TABLE whatsapp_hub.products ADD CONSTRAINT products_sales_values_chk CHECK (
  coalesce(price_full, 0) >= 0 AND coalesce(price_promo, 0) >= 0
  AND (code IS NULL OR code ~ '^[a-z0-9_-]{2,60}$')
  AND (installments IS NULL OR installments BETWEEN 1 AND 24)
  AND (promo_starts_at IS NULL OR promo_ends_at IS NULL OR promo_starts_at < promo_ends_at)
);

ALTER TABLE whatsapp_hub.ai_agent_config
  ADD COLUMN IF NOT EXISTS reply_delay_seconds INT NOT NULL DEFAULT 12;
ALTER TABLE whatsapp_hub.ai_agent_config DROP CONSTRAINT IF EXISTS ai_agent_config_reply_delay_chk;
ALTER TABLE whatsapp_hub.ai_agent_config
  ADD CONSTRAINT ai_agent_config_reply_delay_chk CHECK (reply_delay_seconds BETWEEN 0 AND 60);
