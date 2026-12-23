-- Das conversas que começaram no período, quantas pessoas compraram depois de conversar.
-- Compra direta na Hotmart, sem mensagem antes, fica só no total de vendas.
CREATE OR REPLACE FUNCTION whatsapp_hub.conversation_sales(p_from timestamptz, p_to timestamptz)
 RETURNS TABLE (started bigint, bought bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'whatsapp_hub', 'public', 'pg_temp'
AS $function$
  SELECT count(*),
         count(*) FILTER (WHERE EXISTS (
           SELECT 1 FROM deals d
            WHERE d.contact_id = c.contact_id AND d.status = 'won' AND d.archived_at IS NULL
              AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id
                            AND NOT COALESCE(m.is_private_note, false) AND m.created_at < d.won_at)))
    FROM conversations c
   WHERE c.created_at >= p_from AND c.created_at <= p_to;
$function$;
REVOKE ALL ON FUNCTION whatsapp_hub.conversation_sales(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION whatsapp_hub.conversation_sales(timestamptz, timestamptz) TO authenticated, service_role;
