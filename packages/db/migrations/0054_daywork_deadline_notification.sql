-- 0054 Benachrichtigung „Stundenlohnzettel einreichen“ (VOB/B § 15 Abs. 3): the submission
-- deadline of a Regiebericht ends today or tomorrow, or passed less than a week ago.

ALTER TABLE notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('invoice_overdue', 'change_order_decided', 'report_signed', 'daywork_deadline'));
