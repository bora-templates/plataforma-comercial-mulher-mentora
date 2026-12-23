-- =============================================================================
-- Busca exata nos materiais.
-- O índice aproximado (ivfflat com 100 listas) deixava de fora os trechos mais
-- parecidos com a pergunta, sem dar erro, porque nasceu com a tabela vazia e a
-- base de cada empresa é pequena. Sem ele a comparação é feita com todos os
-- trechos da empresa.
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS whatsapp_hub;

DROP INDEX IF EXISTS whatsapp_hub.idx_knowledge_chunks_embedding;
