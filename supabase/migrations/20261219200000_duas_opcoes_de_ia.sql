-- Duas opções de IA: OpenAI e Anthropic. O modelo salvo no agente decide qual é.
-- Os modelos antigos da OpenAI saem do ar em 14/01/2027.
SET search_path TO whatsapp_hub, public;

ALTER TABLE whatsapp_hub.ai_agent_config ALTER COLUMN model SET DEFAULT 'gpt-6.1-terra';
UPDATE whatsapp_hub.ai_agent_config
   SET model = CASE WHEN model LIKE 'claude%' THEN 'claude-sonnet-5-5' ELSE 'gpt-6.1-terra' END
 WHERE model NOT IN ('gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5');

-- Busca por palavras na base de conhecimento, para quem usa só a Anthropic (ela
-- não oferece a busca por significado). Ignora acento, porque no WhatsApp quase
-- ninguém acentua.
CREATE OR REPLACE FUNCTION whatsapp_hub._sem_acento(t text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$ SELECT translate(lower(t), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc') $$;

CREATE INDEX IF NOT EXISTS knowledge_chunks_palavras_idx
  ON whatsapp_hub.knowledge_chunks USING gin (to_tsvector('portuguese'::regconfig, whatsapp_hub._sem_acento(content)));

-- p_so_sem_vetor: só os trechos salvos enquanto não havia chave da OpenAI.
CREATE OR REPLACE FUNCTION whatsapp_hub.knowledge_search_palavras(
  p_texto text, p_top_k int, p_org_id uuid, p_so_sem_vetor boolean DEFAULT false
)
RETURNS TABLE (knowledge_base_id uuid, content text, nota real)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = whatsapp_hub, public, pg_temp
AS $$
DECLARE
  q tsquery;
BEGIN
  -- Basta uma das palavras; quem tem mais palavras em comum vem primeiro.
  SELECT string_agg(quote_literal(lexeme), ' | ')::tsquery INTO q
    FROM unnest(to_tsvector('portuguese'::regconfig, whatsapp_hub._sem_acento(p_texto)));
  IF q IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT kc.knowledge_base_id, kc.content,
         ts_rank(to_tsvector('portuguese'::regconfig, whatsapp_hub._sem_acento(kc.content)), q) AS nota
    FROM whatsapp_hub.knowledge_chunks kc
   WHERE kc.org_id = p_org_id
     AND (NOT p_so_sem_vetor OR kc.embedding IS NULL)
     AND to_tsvector('portuguese'::regconfig, whatsapp_hub._sem_acento(kc.content)) @@ q
   ORDER BY nota DESC
   LIMIT GREATEST(1, LEAST(p_top_k, 50));
END;
$$;

REVOKE EXECUTE ON FUNCTION whatsapp_hub.knowledge_search_palavras(text, int, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION whatsapp_hub.knowledge_search_palavras(text, int, uuid, boolean) TO service_role;
