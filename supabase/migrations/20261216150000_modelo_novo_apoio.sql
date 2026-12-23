-- ============================================================================
-- Apoio ao modelo novo da interface. Só acrescenta: nada do que existe muda.
--
--   conversation_previews   última mensagem, última fala da pessoa e desde quando
--                           ela espera, sem a tela baixar todas as mensagens.
--   quick_replies           respostas prontas da equipe (atalho com /).
--   ai_message_reviews      a equipe marca a resposta da IA como boa ou a corrigir.
-- ============================================================================
SET search_path TO whatsapp_hub, public;

-- SECURITY INVOKER de propósito: quem chama só enxerga o que as policies deixam.
CREATE OR REPLACE FUNCTION whatsapp_hub.conversation_previews(p_ids UUID[])
RETURNS TABLE (
  conversation_id UUID, preview TEXT, content_type TEXT, direction TEXT, sender_type TEXT,
  last_at TIMESTAMPTZ, last_inbound_at TIMESTAMPTZ, waiting_since TIMESTAMPTZ
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = whatsapp_hub, public, pg_temp
AS $$
  SELECT c.id, left(u.content, 240), u.content_type::text, u.direction::text, u.sender_type::text,
         u.created_at, i.at, w.at
  FROM whatsapp_hub.conversations c
  LEFT JOIN LATERAL (
    SELECT m.content, m.content_type, m.direction, m.sender_type, m.created_at
    FROM whatsapp_hub.messages m
    WHERE m.conversation_id = c.id AND NOT m.is_private_note
    ORDER BY m.created_at DESC LIMIT 1
  ) u ON TRUE
  LEFT JOIN LATERAL (
    SELECT m.created_at AS at FROM whatsapp_hub.messages m
    WHERE m.conversation_id = c.id AND m.direction = 'inbound'
    ORDER BY m.created_at DESC LIMIT 1
  ) i ON TRUE
  LEFT JOIN LATERAL (
    SELECT min(m.created_at) AS at FROM whatsapp_hub.messages m
    WHERE u.direction = 'inbound' AND m.conversation_id = c.id AND m.direction = 'inbound'
      AND m.created_at > COALESCE((
        SELECT max(o.created_at) FROM whatsapp_hub.messages o
        WHERE o.conversation_id = c.id AND o.direction = 'outbound' AND NOT o.is_private_note
      ), '-infinity'::timestamptz)
  ) w ON TRUE
  WHERE c.id = ANY(p_ids)
$$;
REVOKE ALL ON FUNCTION whatsapp_hub.conversation_previews(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION whatsapp_hub.conversation_previews(UUID[]) TO authenticated, service_role;

CREATE TABLE IF NOT EXISTS whatsapp_hub.quick_replies (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     UUID NOT NULL DEFAULT whatsapp_hub.current_org_id() REFERENCES whatsapp_hub.organizations(id) ON DELETE CASCADE,
  shortcut   TEXT NOT NULL CHECK (shortcut ~ '^[a-z0-9_-]{1,30}$'),
  content    TEXT NOT NULL CHECK (length(btrim(content)) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, shortcut)
);

CREATE TABLE IF NOT EXISTS whatsapp_hub.ai_message_reviews (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      UUID NOT NULL DEFAULT whatsapp_hub.current_org_id() REFERENCES whatsapp_hub.organizations(id) ON DELETE CASCADE,
  message_id  UUID NOT NULL UNIQUE REFERENCES whatsapp_hub.messages(id) ON DELETE CASCADE,
  rating      TEXT NOT NULL CHECK (rating IN ('boa', 'corrigir', 'ajustada')),
  suggestion  TEXT CHECK (suggestion IS NULL OR length(suggestion) <= 4000),
  reviewed_by UUID DEFAULT auth.uid(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_message_reviews_org_idx ON whatsapp_hub.ai_message_reviews (org_id, updated_at DESC);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['quick_replies', 'ai_message_reviews'] LOOP
    EXECUTE format('ALTER TABLE whatsapp_hub.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON whatsapp_hub.%I', t || '_org', t);
    EXECUTE format(
      'CREATE POLICY %I ON whatsapp_hub.%I FOR ALL TO authenticated '
      || 'USING (org_id = whatsapp_hub.current_org_id() AND whatsapp_hub.current_org_active()) '
      || 'WITH CHECK (org_id = whatsapp_hub.current_org_id() AND whatsapp_hub.current_org_active()%s)',
      t || '_org', t,
      -- A revisão só vale para mensagem que a pessoa enxerga (mesma organização).
      CASE WHEN t = 'ai_message_reviews'
        THEN ' AND EXISTS (SELECT 1 FROM whatsapp_hub.messages m WHERE m.id = message_id)' ELSE '' END);
    EXECUTE format('REVOKE ALL ON whatsapp_hub.%I FROM anon', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON whatsapp_hub.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON whatsapp_hub.%I TO service_role', t);
  END LOOP;
END $$;
