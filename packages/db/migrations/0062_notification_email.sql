-- 0062 Benachrichtigungen per E-Mail (Entscheidung Nutzer): each person chooses per kind whether a
-- notification is also sent by e-mail (default: none, only with SMTP). Stored per company, so a
-- person in two companies chooses for each.

ALTER TABLE membership ADD COLUMN notify_email text[] NOT NULL DEFAULT '{}'
  CHECK (notify_email <@ ARRAY['invoice_overdue', 'change_order_decided', 'report_signed',
                               'daywork_deadline', 'assignment_planned', 'incoming_invoice',
                               'report_deadline']::text[]);

ALTER TABLE email_message DROP CONSTRAINT IF EXISTS email_message_kind_check;
ALTER TABLE email_message ADD CONSTRAINT email_message_kind_check CHECK (kind IN (
  'invitation', 'test', 'document', 'dunning', 'password_reset', 'email_verify',
  'operations_alert', 'email_change', 'security_notice', 'notification'));
