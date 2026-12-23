-- Quem esconde o número no WhatsApp chega só com o identificador que a Meta dá à
-- pessoa naquela empresa (BSUID, como BR.1349...). Ele ganha coluna própria, e o
-- telefone fica vazio até a pessoa mostrar o número.
SET search_path TO whatsapp_hub, public;

ALTER TABLE whatsapp_hub.contacts ADD COLUMN IF NOT EXISTS whatsapp_user_id text;

-- O webhook antigo gravava o identificador como se fosse telefone (+BR.1349...).
UPDATE whatsapp_hub.contacts
   SET whatsapp_user_id = ltrim(phone, '+'), phone = NULL
 WHERE phone ~ '^\+[A-Za-z]{2}\.[A-Za-z0-9._-]+$' AND whatsapp_user_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS contacts_org_whatsapp_user_id_key
  ON whatsapp_hub.contacts (org_id, whatsapp_user_id) WHERE whatsapp_user_id IS NOT NULL;
