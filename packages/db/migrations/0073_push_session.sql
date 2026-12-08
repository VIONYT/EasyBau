-- 0073 Push follows the session: a device gets notifications only while the login it subscribed
-- with is alive. Ending sessions (2FA reset for a lost phone, password reset/change, logout)
-- deletes the subscription with it; expired sessions get nothing. The web app re-registers the
-- browser subscription after each login.

-- Subscriptions from before 0073 have no session; the web app registers them again on next start.
DELETE FROM push_subscription;
ALTER TABLE push_subscription
  ADD COLUMN session_id uuid NOT NULL REFERENCES user_session (id) ON DELETE CASCADE;
CREATE INDEX push_subscription_session_idx ON push_subscription (session_id);

CREATE OR REPLACE FUNCTION claim_push_messages(p_limit integer)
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
  JOIN user_session us ON us.id = s.session_id AND us.user_id = s.user_id AND us.expires_at > now()
  WHERE d.kind = ANY (m.notify_push) AND d.created_at > now() - interval '1 day'
    AND (m.valid_until IS NULL OR m.valid_until >= current_date)
$$;
