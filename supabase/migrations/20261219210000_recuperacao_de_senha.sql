-- Recuperação de senha pelo e-mail da própria plataforma (Resend).
-- A tela é pública, então o banco segura o abuso: um pedido por minuto e cinco por
-- hora para cada pessoa. Quem não tem conta e quem passou do limite recebem a mesma
-- resposta, para ninguém descobrir por ali quais e-mails existem.
SET search_path TO whatsapp_hub, public;

CREATE TABLE IF NOT EXISTS whatsapp_hub.password_recovery_requests (
  user_id      uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  last_at      timestamptz NOT NULL DEFAULT now(),
  window_start timestamptz NOT NULL DEFAULT now(),
  count        int NOT NULL DEFAULT 1
);
ALTER TABLE whatsapp_hub.password_recovery_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON whatsapp_hub.password_recovery_requests FROM PUBLIC, anon, authenticated;
GRANT ALL ON whatsapp_hub.password_recovery_requests TO service_role;

-- Devolve a organização de quem pode receber o link agora, ou nada.
CREATE OR REPLACE FUNCTION whatsapp_hub.start_password_recovery(p_email text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = whatsapp_hub, public, pg_temp
AS $$
DECLARE
  v_user uuid;
  v_org  uuid;
  v_ok   boolean;
BEGIN
  SELECT u.id, a.org_id INTO v_user, v_org
    FROM auth.users u JOIN whatsapp_hub.app_users a ON a.user_id = u.id
   WHERE lower(u.email) = lower(trim(p_email)) LIMIT 1;
  IF v_user IS NULL THEN RETURN NULL; END IF;

  INSERT INTO whatsapp_hub.password_recovery_requests AS r (user_id) VALUES (v_user)
  ON CONFLICT (user_id) DO UPDATE SET
    last_at      = now(),
    window_start = CASE WHEN r.window_start < now() - interval '1 hour' THEN now() ELSE r.window_start END,
    count        = CASE WHEN r.window_start < now() - interval '1 hour' THEN 1 ELSE r.count + 1 END
  WHERE r.last_at < now() - interval '1 minute'
    AND (r.count < 5 OR r.window_start < now() - interval '1 hour')
  RETURNING true INTO v_ok;
  RETURN CASE WHEN v_ok THEN v_org END;
END;
$$;
REVOKE EXECUTE ON FUNCTION whatsapp_hub.start_password_recovery(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION whatsapp_hub.start_password_recovery(text) TO service_role;
