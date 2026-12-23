-- Aviso de "Nova mensagem" só quando a equipe precisa olhar.
-- Antes, cada mensagem recebida virava aviso, inclusive as que a IA responde
-- sozinha, e os avisos de repasse para humano se perdiam no meio.
-- Agora não avisa quando a IA está atendendo de verdade: conversa ativa com a
-- IA, sem pausa, IA ligada e ligada no canal, e modo de teste desligado (com o
-- modo de teste, quem não está na lista vai para a equipe, então segue avisando).
CREATE OR REPLACE FUNCTION whatsapp_hub._on_inbound_notify()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'whatsapp_hub', 'public', 'pg_temp'
AS $function$
DECLARE
  contact_name TEXT;
  contact_phone TEXT;
  title_txt TEXT;
  body_txt TEXT;
  conv_status TEXT;
  conv_paused BOOLEAN;
  conv_channel TEXT;
  ia_atende BOOLEAN := false;
BEGIN
  IF NEW.direction <> 'inbound'
     OR NEW.sender_type <> 'contact'
     OR COALESCE(NEW.is_private_note, false) = true
  THEN
    RETURN NEW;
  END IF;

  SELECT c.name, c.phone, conv.status::text, COALESCE(conv.ai_paused, false), conv.channel::text
    INTO contact_name, contact_phone, conv_status, conv_paused, conv_channel
    FROM whatsapp_hub.conversations conv
    JOIN whatsapp_hub.contacts c ON c.id = conv.contact_id
   WHERE conv.id = NEW.conversation_id;

  IF conv_status = 'ai_active' AND NOT conv_paused THEN
    SELECT EXISTS (
      SELECT 1 FROM whatsapp_hub.ai_agent_config a
       WHERE a.org_id = NEW.org_id
         AND a.is_active
         AND NOT COALESCE(a.test_mode, false)
         AND CASE WHEN conv_channel = 'instagram' THEN COALESCE(a.active_instagram, false)
                  ELSE COALESCE(a.active_whatsapp, true) END
    ) INTO ia_atende;
  END IF;

  IF ia_atende THEN
    RETURN NEW;
  END IF;

  title_txt := 'Nova mensagem de ' || COALESCE(NULLIF(contact_name, ''), contact_phone, 'contato');
  body_txt  := LEFT(COALESCE(NEW.content, '[' || NEW.content_type::text || ']'), 140);

  PERFORM whatsapp_hub._fanout_notification(
    NEW.org_id,
    'new_message'::whatsapp_hub.notification_type,
    NEW.conversation_id,
    NEW.id,
    title_txt,
    body_txt
  );

  RETURN NEW;
END;
$function$;
