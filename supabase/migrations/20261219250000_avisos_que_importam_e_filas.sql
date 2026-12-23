-- ============================================================================
-- Sininho com o que precisa de alguém, e filas que dizem quem deve resposta.
-- 1. Quem assume a conversa não recebe aviso de si mesmo; quem recebe a conversa
--    de um colega, sim.
-- 2. Aviso novo: venda, mensagem não entregue e IA parada. Aviso resolvido
--    (alguém respondeu, a conversa voltou para a IA ou foi fechada) vira lido.
-- 3. Conversa devolvida para a IA: ela responde o que ficou sem resposta.
-- 4. Mensagem que falhou não conta como resposta dada.
-- 5. Venda que volta para "Fechou" mantém a data da compra.
-- Idempotente.
-- ============================================================================
SET search_path TO whatsapp_hub, public;

ALTER TYPE whatsapp_hub.notification_type ADD VALUE IF NOT EXISTS 'venda';
ALTER TYPE whatsapp_hub.notification_type ADD VALUE IF NOT EXISTS 'alerta';

-- Quando a IA passou a conversa para a equipe. Diferencia de quem assumiu à mão.
ALTER TABLE whatsapp_hub.conversations ADD COLUMN IF NOT EXISTS handoff_at timestamptz;

CREATE INDEX IF NOT EXISTS notifications_abertas_por_conversa
  ON whatsapp_hub.notifications (conversation_id) WHERE NOT is_read;

-- Nome da pessoa para o título do aviso.
CREATE OR REPLACE FUNCTION whatsapp_hub._nome_do_contato(p_conversation uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = whatsapp_hub, public, pg_temp AS $$
DECLARE v text;
BEGIN
  SELECT COALESCE(NULLIF(btrim(c.name), ''), c.phone, 'uma pessoa') INTO v
    FROM whatsapp_hub.conversations conv JOIN whatsapp_hub.contacts c ON c.id = conv.contact_id
   WHERE conv.id = p_conversation;
  RETURN COALESCE(v, 'uma pessoa');
END $$;

-- Avisa o responsável pela conversa ou, sem responsável, a equipe toda. Aviso
-- igual ainda não lido é atualizado, em vez de empilhar outro.
CREATE OR REPLACE FUNCTION whatsapp_hub._avisar_conversa(
  p_org uuid, p_type whatsapp_hub.notification_type, p_conversation uuid, p_message uuid, p_title text, p_body text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = whatsapp_hub, public, pg_temp AS $$
DECLARE v_dono uuid;
BEGIN
  SELECT assigned_to INTO v_dono FROM whatsapp_hub.conversations WHERE id = p_conversation;
  UPDATE whatsapp_hub.notifications SET body = p_body, message_id = p_message, created_at = now()
   WHERE conversation_id = p_conversation AND type = p_type AND title = p_title AND NOT is_read;
  INSERT INTO whatsapp_hub.notifications (org_id, user_id, type, conversation_id, message_id, title, body)
  SELECT p_org, u.user_id, p_type, p_conversation, p_message, p_title, p_body
    FROM whatsapp_hub.app_users u
   WHERE u.org_id = p_org AND u.role IN ('admin', 'operator')
     AND (v_dono IS NULL OR u.user_id = v_dono)
     AND NOT EXISTS (SELECT 1 FROM whatsapp_hub.notifications n
                      WHERE n.user_id = u.user_id AND n.conversation_id = p_conversation
                        AND n.type = p_type AND n.title = p_title AND NOT n.is_read);
END $$;

-- 1. Repasse ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION whatsapp_hub._on_handoff_notify()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = whatsapp_hub, public, pg_temp AS $$
DECLARE
  v_eu   uuid := auth.uid();
  v_quem text;
BEGIN
  -- A IA passou a conversa.
  IF NEW.handoff_at IS NOT NULL AND NEW.handoff_at IS DISTINCT FROM OLD.handoff_at THEN
    PERFORM whatsapp_hub._avisar_conversa(NEW.org_id, 'handoff', NEW.id, NULL,
      'A IA passou ' || whatsapp_hub._nome_do_contato(NEW.id) || ' para a equipe',
      'Abra a conversa para continuar o atendimento.');
    RETURN NEW;
  END IF;
  -- Um colega passou a conversa para outra pessoa.
  IF v_eu IS NOT NULL AND NEW.ai_paused AND NEW.assigned_to IS NOT NULL
     AND NEW.assigned_to IS DISTINCT FROM OLD.assigned_to AND NEW.assigned_to <> v_eu THEN
    SELECT NULLIF(btrim(display_name), '') INTO v_quem FROM whatsapp_hub.app_users WHERE user_id = v_eu LIMIT 1;
    PERFORM whatsapp_hub._avisar_conversa(NEW.org_id, 'handoff', NEW.id, NULL,
      COALESCE(v_quem, 'Alguém da equipe') || ' passou ' || whatsapp_hub._nome_do_contato(NEW.id) || ' para você',
      'Abra a conversa para continuar o atendimento.');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS on_handoff_notify ON whatsapp_hub.conversations;
CREATE TRIGGER on_handoff_notify AFTER UPDATE OF ai_paused, assigned_to, handoff_at ON whatsapp_hub.conversations
  FOR EACH ROW EXECUTE FUNCTION whatsapp_hub._on_handoff_notify();

-- Mensagem recebida -------------------------------------------------------------
CREATE OR REPLACE FUNCTION whatsapp_hub._on_inbound_notify()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = whatsapp_hub, public, pg_temp AS $$
DECLARE
  conv      whatsapp_hub.conversations%ROWTYPE;
  ia_atende boolean := false;
BEGIN
  IF NEW.direction <> 'inbound' OR NEW.sender_type <> 'contact' OR COALESCE(NEW.is_private_note, false) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO conv FROM whatsapp_hub.conversations WHERE id = NEW.conversation_id;

  -- A conversa fechada em que a pessoa volta a escrever reabre com a IA.
  IF (conv.status = 'ai_active' AND NOT COALESCE(conv.ai_paused, false)) OR conv.status = 'closed' THEN
    SELECT EXISTS (
      SELECT 1 FROM whatsapp_hub.ai_agent_config a
       WHERE a.org_id = NEW.org_id AND a.is_active AND NOT COALESCE(a.test_mode, false)
         AND CASE WHEN conv.channel::text = 'instagram' THEN COALESCE(a.active_instagram, false)
                  ELSE COALESCE(a.active_whatsapp, true) END
         AND COALESCE((SELECT ch.ai_enabled FROM whatsapp_hub.channels ch WHERE ch.id = conv.channel_id), true)
    ) INTO ia_atende;
  END IF;
  IF ia_atende THEN RETURN NEW; END IF;

  PERFORM whatsapp_hub._avisar_conversa(NEW.org_id, 'new_message', NEW.conversation_id, NEW.id,
    'Nova mensagem de ' || whatsapp_hub._nome_do_contato(NEW.conversation_id),
    LEFT(COALESCE(NULLIF(btrim(NEW.content), ''), CASE NEW.content_type::text
      WHEN 'image' THEN 'Mandou uma imagem' WHEN 'audio' THEN 'Mandou um áudio' WHEN 'video' THEN 'Mandou um vídeo'
      WHEN 'document' THEN 'Mandou um documento' ELSE 'Mandou uma mensagem' END), 140));
  RETURN NEW;
END $$;

-- 2. Aviso resolvido vira lido ------------------------------------------------
CREATE OR REPLACE FUNCTION whatsapp_hub._on_outbound_resolve()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = whatsapp_hub, public, pg_temp AS $$
BEGIN
  UPDATE whatsapp_hub.notifications SET is_read = true
   WHERE conversation_id = NEW.conversation_id AND NOT is_read
     -- A despedida da IA sai depois do repasse: ela não resolve o repasse.
     AND (type::text IN ('new_message', 'alerta') OR (type::text = 'handoff' AND NEW.sender_type::text IN ('operator', 'owner')));
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS on_outbound_resolve ON whatsapp_hub.messages;
CREATE TRIGGER on_outbound_resolve AFTER INSERT ON whatsapp_hub.messages
  FOR EACH ROW WHEN (NEW.direction = 'outbound' AND NOT NEW.is_private_note)
  EXECUTE FUNCTION whatsapp_hub._on_outbound_resolve();

-- Mensagem que não chegou ao destino.
CREATE OR REPLACE FUNCTION whatsapp_hub._on_message_failed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = whatsapp_hub, public, pg_temp AS $$
BEGIN
  PERFORM whatsapp_hub._avisar_conversa(NEW.org_id, 'alerta', NEW.conversation_id, NEW.id,
    'Mensagem não entregue para ' || whatsapp_hub._nome_do_contato(NEW.conversation_id),
    LEFT(COALESCE(NULLIF(btrim(NEW.content), ''), 'Arquivo'), 140));
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS on_message_failed ON whatsapp_hub.messages;
CREATE TRIGGER on_message_failed AFTER UPDATE OF meta_status ON whatsapp_hub.messages
  FOR EACH ROW WHEN (NEW.direction = 'outbound' AND NEW.meta_status::text = 'failed' AND OLD.meta_status IS DISTINCT FROM NEW.meta_status)
  EXECUTE FUNCTION whatsapp_hub._on_message_failed();

-- Venda confirmada: só para quem administra. Aviso atrasado de compra antiga não conta.
CREATE OR REPLACE FUNCTION whatsapp_hub._on_sale_notify()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = whatsapp_hub, public, pg_temp AS $$
BEGIN
  INSERT INTO whatsapp_hub.notifications (org_id, user_id, type, conversation_id, title, body)
  SELECT NEW.org_id, u.user_id, 'venda',
         (SELECT c.id FROM whatsapp_hub.conversations c WHERE c.contact_id = NEW.contact_id ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1),
         'Venda: ' || COALESCE((SELECT p.name FROM whatsapp_hub.products p WHERE p.id = NEW.product_id), NEW.product_name, 'produto'),
         concat_ws(', ', NULLIF(btrim(NEW.buyer_name), ''),
                   'R$ ' || translate(to_char(NEW.amount, 'FM999G999G990D00'), '.,', ',.'))
    FROM whatsapp_hub.app_users u WHERE u.org_id = NEW.org_id AND u.role = 'admin';
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS on_sale_notify ON whatsapp_hub.hotmart_events;
CREATE TRIGGER on_sale_notify AFTER UPDATE OF result ON whatsapp_hub.hotmart_events
  FOR EACH ROW WHEN (NEW.result = 'venda' AND OLD.result IS DISTINCT FROM 'venda' AND NEW.occurred_at > now() - interval '1 day')
  EXECUTE FUNCTION whatsapp_hub._on_sale_notify();

-- IA sem responder há mais de 5 minutos. Uma vez por espera.
CREATE OR REPLACE FUNCTION whatsapp_hub.avisar_ia_parada()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = whatsapp_hub, public, pg_temp AS $$
DECLARE r record; n integer := 0;
BEGIN
  FOR r IN
    SELECT c.id, c.org_id, w.id AS message_id, w.content, w.created_at
      FROM whatsapp_hub.conversations c
      JOIN whatsapp_hub.ai_agent_config a ON a.org_id = c.org_id AND a.is_active
      JOIN LATERAL (
        SELECT m.id, m.content, m.created_at FROM whatsapp_hub.messages m
         WHERE m.conversation_id = c.id AND m.direction = 'inbound'
           AND m.created_at > COALESCE((SELECT max(o.created_at) FROM whatsapp_hub.messages o
                 WHERE o.conversation_id = c.id AND o.direction = 'outbound' AND NOT o.is_private_note
                   AND o.meta_status::text IS DISTINCT FROM 'failed'), '-infinity'::timestamptz)
         ORDER BY m.created_at LIMIT 1) w ON true
     WHERE c.status = 'ai_active' AND NOT c.ai_paused AND NOT c.archived
       AND c.last_message_at > now() - interval '24 hours'
       AND w.created_at BETWEEN now() - interval '24 hours' AND now() - interval '5 minutes'
       AND NOT EXISTS (SELECT 1 FROM whatsapp_hub.notifications x WHERE x.message_id = w.id AND x.type::text = 'alerta')
  LOOP
    PERFORM whatsapp_hub._avisar_conversa(r.org_id, 'alerta', r.id, r.message_id,
      'A IA não respondeu ' || whatsapp_hub._nome_do_contato(r.id),
      LEFT(COALESCE(NULLIF(btrim(r.content), ''), 'Mandou um arquivo'), 140));
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
SELECT cron.schedule('wh-ia-parada', '*/5 * * * *', 'SELECT whatsapp_hub.avisar_ia_parada()');

-- 3. Devolvida para a IA ------------------------------------------------------
-- Só quando alguém devolve pela tela (auth.uid). A IA que reabre uma conversa
-- fechada já está respondendo, e chamar de novo geraria resposta dobrada.
CREATE OR REPLACE FUNCTION whatsapp_hub._on_return_to_ai()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = whatsapp_hub, public, pg_temp AS $$
DECLARE v_ultima record;
BEGIN
  IF NEW.status = 'closed' OR (OLD.ai_paused AND NOT NEW.ai_paused) THEN
    UPDATE whatsapp_hub.notifications SET is_read = true
     WHERE conversation_id = NEW.id AND NOT is_read AND type::text IN ('new_message', 'handoff', 'alerta');
  END IF;
  IF OLD.ai_paused AND NOT NEW.ai_paused AND NEW.status = 'ai_active' AND auth.uid() IS NOT NULL THEN
    SELECT m.id, m.direction, m.created_at INTO v_ultima FROM whatsapp_hub.messages m
     WHERE m.conversation_id = NEW.id AND NOT m.is_private_note ORDER BY m.created_at DESC LIMIT 1;
    IF v_ultima.direction = 'inbound' AND v_ultima.created_at > now() - interval '24 hours' THEN
      PERFORM whatsapp_hub._invoke_edge_with_body('process-ai-message', jsonb_build_object('message_id', v_ultima.id));
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS on_return_to_ai ON whatsapp_hub.conversations;
CREATE TRIGGER on_return_to_ai AFTER UPDATE OF ai_paused, status ON whatsapp_hub.conversations
  FOR EACH ROW EXECUTE FUNCTION whatsapp_hub._on_return_to_ai();

-- 4. Prévia da lista: quem espera desde a última mensagem que chegou de verdade ---
CREATE OR REPLACE FUNCTION whatsapp_hub.conversation_previews(p_ids uuid[])
RETURNS TABLE(conversation_id uuid, preview text, content_type text, direction text, sender_type text,
              last_at timestamptz, last_inbound_at timestamptz, waiting_since timestamptz)
LANGUAGE sql STABLE SET search_path TO 'whatsapp_hub', 'public', 'pg_temp' AS $$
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
    WHERE m.conversation_id = c.id AND m.direction = 'inbound'
      AND m.created_at > COALESCE((
        SELECT max(o.created_at) FROM whatsapp_hub.messages o
        WHERE o.conversation_id = c.id AND o.direction = 'outbound' AND NOT o.is_private_note
          AND o.meta_status::text IS DISTINCT FROM 'failed'
      ), '-infinity'::timestamptz)
  ) w ON TRUE
  WHERE c.id = ANY(p_ids)
$$;

-- 5. Data da venda ------------------------------------------------------------
CREATE OR REPLACE FUNCTION whatsapp_hub._sync_deal_outcome_ts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = whatsapp_hub, public, pg_temp AS $$
BEGIN
  IF NEW.status = 'won' AND OLD.status IS DISTINCT FROM 'won' THEN
    NEW.won_at := COALESCE(NEW.won_at,
      (SELECT min(h.occurred_at) FROM whatsapp_hub.hotmart_events h
        WHERE NEW.hotmart_transaction IS NOT NULL AND h.org_id = NEW.org_id AND h.transaction = NEW.hotmart_transaction
          AND h.event IN ('PURCHASE_APPROVED', 'PURCHASE_COMPLETE')),
      now());
    NEW.lost_at := NULL;
  ELSIF NEW.status = 'lost' AND OLD.status IS DISTINCT FROM 'lost' THEN
    NEW.lost_at := COALESCE(NEW.lost_at, now());
    NEW.won_at := NULL;
  ELSIF NEW.status = 'open' AND OLD.status IS DISTINCT FROM 'open' THEN
    NEW.won_at := NULL;
    NEW.lost_at := NULL;
    NEW.lost_reason := NULL;
  END IF;
  RETURN NEW;
END $$;

-- Função interna não é chamada por quem usa a tela.
REVOKE EXECUTE ON FUNCTION
  whatsapp_hub._nome_do_contato(uuid),
  whatsapp_hub._avisar_conversa(uuid, whatsapp_hub.notification_type, uuid, uuid, text, text),
  whatsapp_hub._fanout_notification(uuid, whatsapp_hub.notification_type, uuid, uuid, text, text),
  whatsapp_hub.avisar_ia_parada()
FROM PUBLIC, anon, authenticated;

-- Avisos antigos de conversa que já foi respondida ou está com a IA.
UPDATE whatsapp_hub.notifications n SET is_read = true
 WHERE NOT n.is_read AND n.type::text IN ('new_message', 'handoff') AND EXISTS (
   SELECT 1 FROM whatsapp_hub.conversations c WHERE c.id = n.conversation_id
     AND (NOT c.ai_paused OR EXISTS (SELECT 1 FROM whatsapp_hub.messages m
           WHERE m.conversation_id = c.id AND m.direction = 'outbound' AND m.created_at > n.created_at)));
