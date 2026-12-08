-- 0069 Push-Benachrichtigungen (Web Push, optional with PUSH_ENABLED): each person subscribes per
-- device and chooses per kind, like e-mail. The worker sends new notifications through the push
-- service of the browser vendor; a notification is looked at for push exactly once (pushed_at).

CREATE TABLE push_subscription (
  id          uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  user_id     uuid NOT NULL REFERENCES app_user (id),
  endpoint    text NOT NULL CHECK (length(endpoint) <= 1000),
  p256dh      text NOT NULL CHECK (length(p256dh) <= 200),
  auth        text NOT NULL CHECK (length(auth) <= 100),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, endpoint)
);
SELECT enable_tenant_rls('push_subscription');
CREATE INDEX push_subscription_user_idx ON push_subscription (user_id);

ALTER TABLE membership ADD COLUMN notify_push text[] NOT NULL DEFAULT '{}'
  CHECK (notify_push <@ ARRAY['invoice_overdue', 'change_order_decided', 'report_signed',
                              'daywork_deadline', 'assignment_planned', 'incoming_invoice',
                              'report_deadline']::text[]);

ALTER TABLE notification ADD COLUMN pushed_at timestamptz;
-- Existing notifications are never pushed.
UPDATE notification SET pushed_at = now();
CREATE INDEX notification_push_due_idx ON notification (created_at) WHERE pushed_at IS NULL;

-- Worker (all companies): marks due notifications as looked at and returns the messages to send –
-- only kinds the person chose, only on their devices, at most a day old.
CREATE FUNCTION claim_push_messages(p_limit integer)
RETURNS TABLE (endpoint text, p256dh text, auth text, title text, body text, route text)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH due AS (
    UPDATE notification n SET pushed_at = now()
    WHERE n.id IN (
      SELECT q.id FROM notification q WHERE q.pushed_at IS NULL
      ORDER BY q.created_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
    RETURNING n.tenant_id, n.user_id, n.kind, n.title, n.body, n.route, n.created_at)
  SELECT s.endpoint, s.p256dh, s.auth, d.title, d.body, d.route
  FROM due d
  JOIN membership m ON m.tenant_id = d.tenant_id AND m.user_id = d.user_id
  JOIN app_user u ON u.id = d.user_id AND u.is_active
  JOIN push_subscription s ON s.tenant_id = d.tenant_id AND s.user_id = d.user_id
  WHERE d.kind = ANY (m.notify_push) AND d.created_at > now() - interval '1 day'
    AND (m.valid_until IS NULL OR m.valid_until >= current_date)
$$;
REVOKE ALL ON FUNCTION claim_push_messages(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_push_messages(integer) TO opc_app;

-- The push service answered 404/410: the browser dropped the subscription.
CREATE FUNCTION drop_push_subscription(p_endpoint text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DELETE FROM push_subscription WHERE endpoint = p_endpoint
$$;
REVOKE ALL ON FUNCTION drop_push_subscription(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION drop_push_subscription(text) TO opc_app;
