-- ============================================================================
-- Contato com quem abriu o pagamento da Hotmart e não concluiu. Nasce desligado
-- e só sai com modelo aprovado pela Meta. Quem envia é a função ai-follow-ups.
--   ai_payment_touches   um registro por contato feito, um por pessoa por dia.
-- ============================================================================
ALTER TABLE whatsapp_hub.ai_follow_up_config
  ADD COLUMN IF NOT EXISTS payment_enabled            BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS payment_failed_template_id UUID REFERENCES whatsapp_hub.templates(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS payment_open_template_id   UUID REFERENCES whatsapp_hub.templates(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS whatsapp_hub.ai_payment_touches (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           UUID NOT NULL REFERENCES whatsapp_hub.organizations(id) ON DELETE CASCADE,
  contact_id       UUID NOT NULL REFERENCES whatsapp_hub.contacts(id) ON DELETE CASCADE,
  hotmart_event_id UUID NOT NULL UNIQUE REFERENCES whatsapp_hub.hotmart_events(id) ON DELETE CASCADE,
  conversation_id  UUID REFERENCES whatsapp_hub.conversations(id) ON DELETE SET NULL,
  message_id       UUID REFERENCES whatsapp_hub.messages(id) ON DELETE SET NULL,
  kind             TEXT NOT NULL CHECK (kind IN ('recusado', 'aberto')),
  decision         TEXT NOT NULL DEFAULT 'processando' CHECK (decision IN ('processando', 'enviar', 'erro')),
  reason           TEXT,
  content          TEXT,
  day              DATE NOT NULL DEFAULT (now() AT TIME ZONE 'America/Sao_Paulo')::date,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, contact_id, day)
);
CREATE INDEX IF NOT EXISTS ai_payment_touches_org_idx ON whatsapp_hub.ai_payment_touches (org_id, created_at DESC);
ALTER TABLE whatsapp_hub.ai_payment_touches ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ai_payment_touches_read ON whatsapp_hub.ai_payment_touches;
CREATE POLICY ai_payment_touches_read ON whatsapp_hub.ai_payment_touches FOR SELECT TO authenticated
  USING (org_id = whatsapp_hub.current_org_id() AND whatsapp_hub.current_org_active() AND whatsapp_hub.current_user_role() = 'admin');
REVOKE ALL ON whatsapp_hub.ai_payment_touches FROM anon, authenticated;
GRANT SELECT ON whatsapp_hub.ai_payment_touches TO authenticated;
GRANT ALL ON whatsapp_hub.ai_payment_touches TO service_role;
