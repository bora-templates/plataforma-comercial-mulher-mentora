-- ============================================================================
-- Áudio enviado pelo celular do dono do número também vira texto
-- ----------------------------------------------------------------------------
-- O gatilho on_audio_inbound só chamava transcribe-audio para áudio do contato.
-- Áudio que o dono grava no próprio WhatsApp (sender_type 'owner', vindo do
-- webhook da Zernio ou do UAZAPI) entrava na conversa só com o player. Agora os
-- dois casos chamam a função; ela é quem decide que só o do contato aciona a IA.
-- Idempotente: CREATE OR REPLACE na função, o gatilho continua o mesmo.
-- ============================================================================

SET search_path TO whatsapp_hub, public;

CREATE OR REPLACE FUNCTION whatsapp_hub._on_audio_inbound()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = whatsapp_hub, public, pg_temp
AS $$
BEGIN
  IF NEW.content_type = 'audio'
     AND COALESCE(NEW.is_private_note, false) = false
     AND NEW.media_url IS NOT NULL
     AND (
       (NEW.direction = 'inbound' AND NEW.sender_type = 'contact')
       OR (NEW.direction = 'outbound' AND NEW.sender_type::text = 'owner')
     )
  THEN
    PERFORM whatsapp_hub._invoke_edge_with_body(
      'transcribe-audio',
      jsonb_build_object('message_id', NEW.id)
    );
  END IF;
  RETURN NEW;
END;
$$;
