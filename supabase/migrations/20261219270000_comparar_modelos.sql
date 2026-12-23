-- Respostas refeitas com outro modelo, para comparar antes de trocar. Nada daqui
-- é enviado a ninguém. Só o servidor lê e escreve.
SET search_path TO whatsapp_hub, public;
CREATE TABLE IF NOT EXISTS whatsapp_hub.ai_simulations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES whatsapp_hub.organizations(id) ON DELETE CASCADE,
  message_id    uuid NOT NULL REFERENCES whatsapp_hub.messages(id) ON DELETE CASCADE,
  run           text NOT NULL,
  model         text NOT NULL,
  reply         text,
  corrected     text[],
  error         text,
  ms            integer,
  input_tokens  integer,
  cached_tokens integer,
  output_tokens integer,
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE whatsapp_hub.ai_simulations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON whatsapp_hub.ai_simulations FROM anon, authenticated;
