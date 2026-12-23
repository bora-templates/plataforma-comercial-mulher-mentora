-- ============================================================================
-- Follow-up escrito pela IA, para quem parou de responder no meio da conversa.
--
--   ai_follow_up_config   liga/desliga, espera de cada toque e horário.
--   ai_follow_ups         um registro por toque. A chave é a última mensagem da
--                         pessoa: quando ela responde, a contagem recomeça.
--
-- Nasce desligado. Quem decide, escreve e envia é a função ai-follow-ups.
-- ============================================================================
SET search_path TO whatsapp_hub, public;

CREATE TABLE IF NOT EXISTS whatsapp_hub.ai_follow_up_config (
  org_id        UUID PRIMARY KEY DEFAULT whatsapp_hub.current_org_id() REFERENCES whatsapp_hub.organizations(id) ON DELETE CASCADE,
  enabled       BOOLEAN NOT NULL DEFAULT false,
  -- Minutos depois da última mensagem da IA. Tudo dentro das 24h da Meta.
  delay_minutes INTEGER[] NOT NULL DEFAULT '{60,300,1320}'
    CHECK (cardinality(delay_minutes) BETWEEN 1 AND 3 AND 10 <= ALL (delay_minutes) AND 1380 >= ALL (delay_minutes)),
  start_hour    SMALLINT NOT NULL DEFAULT 8  CHECK (start_hour BETWEEN 0 AND 23),
  end_hour      SMALLINT NOT NULL DEFAULT 21 CHECK (end_hour BETWEEN 1 AND 24),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_hour > start_hour)
);

CREATE TABLE IF NOT EXISTS whatsapp_hub.ai_follow_ups (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            UUID NOT NULL REFERENCES whatsapp_hub.organizations(id) ON DELETE CASCADE,
  conversation_id   UUID NOT NULL REFERENCES whatsapp_hub.conversations(id) ON DELETE CASCADE,
  anchor_message_id UUID NOT NULL REFERENCES whatsapp_hub.messages(id) ON DELETE CASCADE,
  step              SMALLINT NOT NULL CHECK (step BETWEEN 1 AND 3),
  decision          TEXT NOT NULL DEFAULT 'processando'
    CHECK (decision IN ('processando', 'enviar', 'aguardar', 'encerrar', 'bloqueado', 'erro')),
  reason            TEXT,
  content           TEXT,
  message_id        UUID REFERENCES whatsapp_hub.messages(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (anchor_message_id, step)
);
CREATE INDEX IF NOT EXISTS ai_follow_ups_org_idx ON whatsapp_hub.ai_follow_ups (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_follow_ups_conversation_idx ON whatsapp_hub.ai_follow_ups (conversation_id);

ALTER TABLE whatsapp_hub.ai_follow_up_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_hub.ai_follow_ups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_follow_up_config_admin ON whatsapp_hub.ai_follow_up_config;
CREATE POLICY ai_follow_up_config_admin ON whatsapp_hub.ai_follow_up_config FOR ALL TO authenticated
  USING (org_id = whatsapp_hub.current_org_id() AND whatsapp_hub.current_org_active() AND whatsapp_hub.current_user_role() = 'admin')
  WITH CHECK (org_id = whatsapp_hub.current_org_id() AND whatsapp_hub.current_org_active() AND whatsapp_hub.current_user_role() = 'admin');

DROP POLICY IF EXISTS ai_follow_ups_read ON whatsapp_hub.ai_follow_ups;
CREATE POLICY ai_follow_ups_read ON whatsapp_hub.ai_follow_ups FOR SELECT TO authenticated
  USING (org_id = whatsapp_hub.current_org_id() AND whatsapp_hub.current_org_active() AND whatsapp_hub.current_user_role() = 'admin');

REVOKE ALL ON whatsapp_hub.ai_follow_up_config, whatsapp_hub.ai_follow_ups FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON whatsapp_hub.ai_follow_up_config TO authenticated;
GRANT SELECT ON whatsapp_hub.ai_follow_ups TO authenticated;
GRANT ALL ON whatsapp_hub.ai_follow_up_config, whatsapp_hub.ai_follow_ups TO service_role;

DO $$
BEGIN
  PERFORM cron.unschedule('wh-ai-follow-ups');
EXCEPTION WHEN OTHERS THEN
  NULL; -- ainda não existia
END $$;
SELECT cron.schedule(
  'wh-ai-follow-ups',
  '*/10 * * * *',
  $cron$SELECT whatsapp_hub._cron_invoke_edge('ai-follow-ups')$cron$
);
