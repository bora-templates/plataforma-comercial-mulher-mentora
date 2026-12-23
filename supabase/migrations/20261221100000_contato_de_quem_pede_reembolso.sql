-- Contato com quem pede reembolso na Hotmart (aviso PURCHASE_PROTEST).
--   refund_requests   um registro por pedido: o produto, quando comprou, se está dentro
--                     dos 7 dias de garantia, se a IA chamou e o motivo que a pessoa deu.
-- A função ai-follow-ups cria o registro e, com o contato ligado e o modelo aprovado
-- pela Meta, manda a mensagem. A process-ai-message grava o motivo quando a IA
-- marca [MOTIVO_REEMBOLSO: ...] na resposta. A IA não faz o reembolso.
ALTER TABLE whatsapp_hub.ai_follow_up_config
  ADD COLUMN IF NOT EXISTS refund_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS refund_template_id UUID REFERENCES whatsapp_hub.templates(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS whatsapp_hub.refund_requests (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            UUID NOT NULL REFERENCES whatsapp_hub.organizations(id) ON DELETE CASCADE,
  hotmart_event_id  UUID NOT NULL UNIQUE REFERENCES whatsapp_hub.hotmart_events(id) ON DELETE CASCADE,
  contact_id        UUID REFERENCES whatsapp_hub.contacts(id) ON DELETE SET NULL,
  transaction       TEXT,
  product_name      TEXT,
  amount            NUMERIC(12,2),
  bought_at         TIMESTAMPTZ,
  requested_at      TIMESTAMPTZ NOT NULL,
  within_guarantee  BOOLEAN,
  decision          TEXT NOT NULL DEFAULT 'processando'
                    CHECK (decision IN ('processando', 'enviar', 'erro', 'sem_envio')),
  reason            TEXT,
  content           TEXT,
  conversation_id   UUID REFERENCES whatsapp_hub.conversations(id) ON DELETE SET NULL,
  message_id        UUID REFERENCES whatsapp_hub.messages(id) ON DELETE SET NULL,
  motivo            TEXT,
  motivo_at         TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS refund_requests_org_idx ON whatsapp_hub.refund_requests (org_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS refund_requests_contact_idx ON whatsapp_hub.refund_requests (contact_id);
ALTER TABLE whatsapp_hub.refund_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS refund_requests_read ON whatsapp_hub.refund_requests;
CREATE POLICY refund_requests_read ON whatsapp_hub.refund_requests FOR SELECT TO authenticated
  USING (org_id = whatsapp_hub.current_org_id() AND whatsapp_hub.current_org_active());
REVOKE ALL ON whatsapp_hub.refund_requests FROM anon, authenticated;
GRANT SELECT ON whatsapp_hub.refund_requests TO authenticated;
GRANT ALL ON whatsapp_hub.refund_requests TO service_role;

-- Pedidos que chegaram antes do contato automático entram na lista, sem envio.
-- No aviso de pedido de reembolso a Hotmart repete a data da compra: o pedido é a hora em que o aviso chegou.
INSERT INTO whatsapp_hub.refund_requests (org_id, hotmart_event_id, contact_id, transaction, product_name, amount, bought_at,
                                          requested_at, within_guarantee, decision, reason)
SELECT p.org_id, p.id, p.contact_id, p.transaction, COALESCE(pr.name, p.product_name), p.amount, s.bought_at, p.created_at,
       CASE WHEN s.bought_at IS NULL THEN NULL ELSE p.created_at - s.bought_at <= interval '7 days' END,
       'sem_envio', 'Pedido anterior ao contato automático.'
  FROM whatsapp_hub.hotmart_events p
  LEFT JOIN whatsapp_hub.products pr ON pr.id = p.product_id
  LEFT JOIN LATERAL (SELECT min(x.occurred_at) AS bought_at FROM whatsapp_hub.hotmart_events x
                      WHERE x.org_id = p.org_id AND x.transaction = p.transaction
                        AND x.event IN ('PURCHASE_APPROVED', 'PURCHASE_COMPLETE')) s ON true
 WHERE p.event = 'PURCHASE_PROTEST' AND COALESCE(p.result, '') <> 'teste'
ON CONFLICT (hotmart_event_id) DO NOTHING;
