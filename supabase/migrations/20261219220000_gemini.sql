-- Terceira opção de IA: Gemini. Ele também gera os vetores da base de
-- conhecimento quando não há chave da OpenAI. Vetor de um modelo não se compara
-- com o de outro, então cada trecho passa a guardar o modelo que o gerou, e a
-- busca por significado filtra por ele.
SET search_path TO whatsapp_hub, public;

ALTER TABLE whatsapp_hub.knowledge_chunks ADD COLUMN IF NOT EXISTS embedding_model text;
UPDATE whatsapp_hub.knowledge_chunks
   SET embedding_model = 'text-embedding-3-small'
 WHERE embedding IS NOT NULL AND embedding_model IS NULL;

DROP FUNCTION IF EXISTS whatsapp_hub.knowledge_search(vector, int, uuid);
DROP FUNCTION IF EXISTS whatsapp_hub.knowledge_search(vector, int, uuid, text);

-- p_embedding_model: só os trechos gerados por esse modelo. Sem ele, todos.
CREATE FUNCTION whatsapp_hub.knowledge_search(
  p_query_embedding vector(1536),
  p_top_k           int  DEFAULT 5,
  p_org_id          uuid DEFAULT NULL,
  p_embedding_model text DEFAULT NULL
)
RETURNS TABLE (id uuid, knowledge_base_id uuid, content text, similarity real)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = whatsapp_hub, public, pg_temp
AS $$
DECLARE
  v_org uuid := COALESCE(p_org_id, whatsapp_hub.current_org_id());
BEGIN
  IF v_org IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT kc.id, kc.knowledge_base_id, kc.content,
         (1 - (kc.embedding <=> p_query_embedding))::real AS similarity
    FROM whatsapp_hub.knowledge_chunks kc
   WHERE kc.org_id = v_org
     AND kc.embedding IS NOT NULL
     AND (p_embedding_model IS NULL OR kc.embedding_model = p_embedding_model)
   ORDER BY kc.embedding <=> p_query_embedding
   LIMIT GREATEST(1, LEAST(p_top_k, 50));
END;
$$;

REVOKE EXECUTE ON FUNCTION whatsapp_hub.knowledge_search(vector, int, uuid, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION whatsapp_hub.knowledge_search(vector, int, uuid, text) TO authenticated, service_role;

DROP FUNCTION IF EXISTS whatsapp_hub.knowledge_search_palavras(text, int, uuid, boolean);
DROP FUNCTION IF EXISTS whatsapp_hub.knowledge_search_palavras(text, int, uuid, boolean, text);

-- p_so_sem_vetor: só os trechos que a busca por significado não alcança, ou
-- seja, os sem vetor e os que têm vetor de um modelo diferente de p_modelo_atual.
CREATE FUNCTION whatsapp_hub.knowledge_search_palavras(
  p_texto text, p_top_k int, p_org_id uuid, p_so_sem_vetor boolean DEFAULT false, p_modelo_atual text DEFAULT NULL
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
     AND (NOT p_so_sem_vetor
          OR kc.embedding IS NULL
          OR (p_modelo_atual IS NOT NULL AND kc.embedding_model IS DISTINCT FROM p_modelo_atual))
     AND to_tsvector('portuguese'::regconfig, whatsapp_hub._sem_acento(kc.content)) @@ q
   ORDER BY nota DESC
   LIMIT GREATEST(1, LEAST(p_top_k, 50));
END;
$$;

REVOKE EXECUTE ON FUNCTION whatsapp_hub.knowledge_search_palavras(text, int, uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION whatsapp_hub.knowledge_search_palavras(text, int, uuid, boolean, text) TO service_role;
