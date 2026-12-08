-- 0074 Härtung aus dem Sicherheitsaudit run-2 (keine Befunde, Absicherung in der Datenbank):
-- 1. Push: a gone subscription is dropped by its id (one row of one company), not by endpoint.
-- 2. Personaltabellen: the person must belong to the company of the row (user ids are global).
-- 3. document_item.delivery_note_id / payment_plan_rate_id only within the same project.
-- 4. payment_plan_rate_check raises a check_violation instead of the generic P0001.

DROP FUNCTION claim_push_messages(integer);
CREATE FUNCTION claim_push_messages(p_limit integer)
RETURNS TABLE (id uuid, endpoint text, p256dh text, auth text, title text, body text, route text)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH due AS (
    UPDATE notification n SET pushed_at = now()
    WHERE n.id IN (
      SELECT q.id FROM notification q WHERE q.pushed_at IS NULL
      ORDER BY q.created_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
    RETURNING n.tenant_id, n.user_id, n.kind, n.title, n.body, n.route, n.created_at)
  SELECT s.id, s.endpoint, s.p256dh, s.auth, d.title, d.body, d.route
  FROM due d
  JOIN membership m ON m.tenant_id = d.tenant_id AND m.user_id = d.user_id
  JOIN app_user u ON u.id = d.user_id AND u.is_active
  JOIN push_subscription s ON s.tenant_id = d.tenant_id AND s.user_id = d.user_id
  JOIN user_session us ON us.id = s.session_id AND us.user_id = s.user_id AND us.expires_at > now()
  WHERE d.kind = ANY (m.notify_push) AND d.created_at > now() - interval '1 day'
    AND (m.valid_until IS NULL OR m.valid_until >= current_date)
$$;
REVOKE ALL ON FUNCTION claim_push_messages(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_push_messages(integer) TO opc_app;

DROP FUNCTION drop_push_subscription(text);
CREATE FUNCTION drop_push_subscription(p_id uuid)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DELETE FROM push_subscription WHERE id = p_id
$$;
REVOKE ALL ON FUNCTION drop_push_subscription(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION drop_push_subscription(uuid) TO opc_app;

-- New rows only: a reversal of an ex-employee's time stays possible, old rows stay valid.
CREATE FUNCTION user_in_tenant_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'time_entry' THEN
    IF NEW.reverses_entry_id IS NOT NULL THEN
      RETURN NEW;
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM membership WHERE tenant_id = NEW.tenant_id AND user_id = NEW.user_id) THEN
    RAISE EXCEPTION 'user % is not a member of this company', NEW.user_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER trg_time_entry_user BEFORE INSERT OR UPDATE OF user_id ON time_entry
  FOR EACH ROW EXECUTE FUNCTION user_in_tenant_check();
CREATE TRIGGER trg_schedule_assignment_user BEFORE INSERT OR UPDATE OF user_id ON schedule_assignment
  FOR EACH ROW EXECUTE FUNCTION user_in_tenant_check();
CREATE TRIGGER trg_absence_user BEFORE INSERT OR UPDATE OF user_id ON absence
  FOR EACH ROW EXECUTE FUNCTION user_in_tenant_check();
CREATE TRIGGER trg_vacation_account_user BEFORE INSERT OR UPDATE OF user_id ON vacation_account
  FOR EACH ROW EXECUTE FUNCTION user_in_tenant_check();
CREATE TRIGGER trg_push_subscription_user BEFORE INSERT OR UPDATE OF user_id ON push_subscription
  FOR EACH ROW EXECUTE FUNCTION user_in_tenant_check();

CREATE FUNCTION document_item_link_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.delivery_note_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM document d JOIN document n ON n.project_id = d.project_id
    WHERE d.id = NEW.document_id AND n.id = NEW.delivery_note_id AND n.type = 'delivery_note'
  ) THEN
    RAISE EXCEPTION 'delivery note of another project' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.payment_plan_rate_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM document d JOIN payment_plan_rate r ON r.id = NEW.payment_plan_rate_id
    JOIN document o ON o.id = r.document_id AND o.project_id = d.project_id
    WHERE d.id = NEW.document_id
  ) THEN
    RAISE EXCEPTION 'payment plan rate of another project' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER trg_document_item_link_check
  BEFORE INSERT OR UPDATE OF delivery_note_id, payment_plan_rate_id ON document_item
  FOR EACH ROW EXECUTE FUNCTION document_item_link_check();

CREATE OR REPLACE FUNCTION payment_plan_rate_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM document WHERE id = NEW.document_id AND type = 'order_confirmation') THEN
    RAISE EXCEPTION 'payment plan rates belong to an order confirmation' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
