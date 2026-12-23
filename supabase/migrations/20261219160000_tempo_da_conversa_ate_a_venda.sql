-- Tempo médio da primeira mensagem até a compra, nas vendas fechadas no período.
-- Só entra quem conversou antes de comprar. Para quem já tinha comprado, a conta
-- começa na primeira mensagem depois da compra anterior.
CREATE OR REPLACE FUNCTION whatsapp_hub.conversation_close_time(p_from timestamptz, p_to timestamptz)
 RETURNS TABLE (sales bigint, avg_ms double precision)
 LANGUAGE sql
 STABLE
 SET search_path TO 'whatsapp_hub', 'public', 'pg_temp'
AS $function$
  WITH won AS (
    SELECT d.won_at, d.contact_id,
           (SELECT max(a.won_at) FROM deals a
             WHERE a.contact_id = d.contact_id AND a.status = 'won' AND a.archived_at IS NULL AND a.won_at < d.won_at) AS previous
      FROM deals d
     WHERE d.status = 'won' AND d.archived_at IS NULL AND d.won_at >= p_from AND d.won_at <= p_to
  ), timed AS (
    SELECT w.won_at,
           (SELECT min(m.created_at) FROM conversations c JOIN messages m ON m.conversation_id = c.id
             WHERE c.contact_id = w.contact_id AND NOT COALESCE(m.is_private_note, false)
               AND m.created_at < w.won_at AND (w.previous IS NULL OR m.created_at > w.previous)) AS first_message
      FROM won w
  )
  SELECT count(first_message), (avg(extract(epoch FROM won_at - first_message)) * 1000)::double precision
    FROM timed WHERE first_message IS NOT NULL;
$function$;
REVOKE ALL ON FUNCTION whatsapp_hub.conversation_close_time(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION whatsapp_hub.conversation_close_time(timestamptz, timestamptz) TO authenticated, service_role;
