-- ============================================================================
-- Follow-up da IA: quem disse "vou pensar" ou marcou um dia.
--   return_mode   combinado  a IA retoma na hora marcada (dentro das 24h)
--                 duvida     um retorno só, no dia seguinte, sobre a dúvida
--                 equipe     passa das 24h da Meta: vira próxima ação no card
--                 chama      a pessoa disse que ela mesma chama: nada sai
--   return_at     quando retomar (nulo em "chama")
--   notified_at   quando a equipe foi avisada de que a data chegou
-- ============================================================================
ALTER TABLE whatsapp_hub.ai_follow_ups
  ADD COLUMN IF NOT EXISTS return_mode TEXT CHECK (return_mode IN ('combinado', 'duvida', 'equipe', 'chama')),
  ADD COLUMN IF NOT EXISTS return_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS ai_follow_ups_team_due_idx ON whatsapp_hub.ai_follow_ups (return_at)
  WHERE return_mode = 'equipe' AND notified_at IS NULL;

-- Fora das 24h só sai modelo aprovado pela Meta. Sem modelo aprovado, a data
-- combinada vira aviso para a equipe e o retorno de 3 dias não sai.
ALTER TABLE whatsapp_hub.ai_follow_up_config
  ADD COLUMN IF NOT EXISTS return_template_id UUID REFERENCES whatsapp_hub.templates(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS last_template_id   UUID REFERENCES whatsapp_hub.templates(id) ON DELETE SET NULL;
ALTER TABLE whatsapp_hub.ai_follow_ups DROP CONSTRAINT IF EXISTS ai_follow_ups_step_check;
ALTER TABLE whatsapp_hub.ai_follow_ups ADD CONSTRAINT ai_follow_ups_step_check CHECK (step BETWEEN 1 AND 4);
