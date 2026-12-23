-- A conta master (is_super_admin) só é alterada ou removida por outra conta master.
SET search_path TO whatsapp_hub, public;
CREATE OR REPLACE FUNCTION whatsapp_hub._app_users_guard_master()
RETURNS trigger LANGUAGE plpgsql SET search_path TO whatsapp_hub, public AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND OLD.is_super_admin AND NOT whatsapp_hub.is_super_admin()
     AND (TG_OP = 'DELETE' OR NEW.role IS DISTINCT FROM OLD.role) THEN
    RAISE EXCEPTION 'A conta master só pode ser alterada por ela mesma.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_app_users_guard_master ON whatsapp_hub.app_users;
CREATE TRIGGER trg_app_users_guard_master BEFORE UPDATE OR DELETE ON whatsapp_hub.app_users
  FOR EACH ROW EXECUTE FUNCTION whatsapp_hub._app_users_guard_master();
