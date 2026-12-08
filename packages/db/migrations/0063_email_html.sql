-- 0063 HTML-E-Mails mit Signatur (Entscheidung Nutzer: automatisch aus den Firmendaten, für
-- Dokumente und Mahnungen, abschaltbar): a message can carry an HTML part next to the text, and an
-- attachment can be an inline image (the logo) referenced by its Content-ID.

ALTER TABLE email_message ADD COLUMN IF NOT EXISTS body_html text;
ALTER TABLE email_attachment ADD COLUMN IF NOT EXISTS content_id text
  CHECK (content_id IS NULL OR content_id ~ '^[A-Za-z0-9._@-]{1,100}$');

-- The result types change, so the functions are dropped and created again.
DROP FUNCTION IF EXISTS claim_email_messages(integer);
CREATE FUNCTION claim_email_messages(p_limit integer)
RETURNS TABLE (id uuid, tenant_id uuid, to_address text, reply_to text, subject text, body_text text,
               attempts smallint, cc_addresses text[], bcc_addresses text[], body_html text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- Messages stuck in "sending" (worker crashed) are retried.
  UPDATE email_message m SET status = 'queued'
    WHERE m.status = 'sending' AND m.next_attempt_at < now() - interval '10 minutes';
  RETURN QUERY
    UPDATE email_message m SET status = 'sending', attempts = m.attempts + 1, next_attempt_at = now()
    WHERE m.id IN (
      SELECT q.id FROM email_message q
      WHERE q.status = 'queued' AND q.next_attempt_at <= now()
      ORDER BY q.created_at
      LIMIT p_limit
      FOR UPDATE SKIP LOCKED)
    RETURNING m.id, m.tenant_id, m.to_address, m.reply_to, m.subject, m.body_text, m.attempts,
              m.cc_addresses, m.bcc_addresses, m.body_html;
END
$$;
REVOKE ALL ON FUNCTION claim_email_messages(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_email_messages(integer) TO opc_app;

DROP FUNCTION IF EXISTS email_message_attachments(uuid);
CREATE FUNCTION email_message_attachments(p_message uuid)
RETURNS TABLE (filename text, storage_key text, mime_type text, content_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT e.filename, coalesce(a.storage_key, t.storage_key, f.storage_key),
         coalesce(a.mime_type, t.mime_type, f.mime_type), e.content_id
  FROM email_attachment e
  LEFT JOIN document_artifact a ON a.id = e.artifact_id
  LEFT JOIN tenant_asset t ON t.id = e.asset_id AND t.tenant_id = e.tenant_id
  LEFT JOIN file f ON f.id = e.file_id AND f.tenant_id = e.tenant_id
  JOIN email_message m ON m.id = e.email_message_id
  WHERE e.email_message_id = p_message AND m.status = 'sending'
  ORDER BY e.position, e.id
$$;
REVOKE ALL ON FUNCTION email_message_attachments(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION email_message_attachments(uuid) TO opc_app;

-- Like 0028, the HTML part is removed together with the text once sent or given up.
CREATE OR REPLACE FUNCTION finish_email_message(p_id uuid, p_ok boolean, p_error text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  m email_message;
BEGIN
  IF p_ok THEN
    UPDATE email_message SET status = 'sent', sent_at = now(), body_text = NULL, body_html = NULL,
                             last_error = NULL
      WHERE id = p_id RETURNING * INTO m;
    -- Document sent: finalized → sent (accepted, rejected or cancelled documents keep their status).
    IF m.document_id IS NOT NULL THEN
      PERFORM set_config('app.tenant_id', m.tenant_id::text, true);
      PERFORM set_config('app.user_id', coalesce(m.created_by::text, ''), true);
      UPDATE document SET status = 'sent', sent_at = coalesce(sent_at, now())
        WHERE id = m.document_id AND status = 'finalized';
      UPDATE change_order_meta SET status = 'offered', offered_at = coalesce(offered_at, now())
        WHERE document_id = m.document_id AND status = 'draft';
      UPDATE document SET sent_at = now()
        WHERE id = m.document_id AND sent_at IS NULL AND status <> 'draft';
    END IF;
  ELSE
    -- Up to 5 attempts with growing pauses (1, 4, 9, 16 minutes), then "failed".
    UPDATE email_message SET
      status = CASE WHEN attempts >= 5 THEN 'failed' ELSE 'queued' END,
      body_text = CASE WHEN attempts >= 5 THEN NULL ELSE body_text END,
      body_html = CASE WHEN attempts >= 5 THEN NULL ELSE body_html END,
      last_error = left(p_error, 500),
      next_attempt_at = now() + make_interval(mins => attempts * attempts)
      WHERE id = p_id;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION finish_email_message(uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finish_email_message(uuid, boolean, text) TO opc_app;
