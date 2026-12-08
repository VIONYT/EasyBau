-- 0068 Erinnerungen ohne geöffnete App (Entscheidung Nutzer): once a day the API process creates
-- the deadline and overdue notifications for every member, and people who chose it get one
-- Sammel-E-Mail instead of one e-mail per notification.

ALTER TABLE membership ADD COLUMN notify_digest boolean NOT NULL DEFAULT false;
-- Set when a notification went out in a Sammel-E-Mail (no audit: delivery bookkeeping only).
ALTER TABLE notification ADD COLUMN digest_at timestamptz;

-- Active members of all companies for the daily run (RLS hides other companies from opc_app).
CREATE OR REPLACE FUNCTION reminder_members()
RETURNS TABLE (tenant_id uuid, user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT m.tenant_id, m.user_id
  FROM membership m JOIN app_user u ON u.id = m.user_id
  WHERE u.is_active AND (m.valid_until IS NULL OR m.valid_until >= current_date)
  ORDER BY m.tenant_id, m.user_id
$$;
REVOKE ALL ON FUNCTION reminder_members() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION reminder_members() TO opc_app;
