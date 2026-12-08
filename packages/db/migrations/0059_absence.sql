-- 0059 Plantafel: Abwesenheiten (Urlaub, Krank, Berufsschule, Sonstiges), entered by the office
-- (project.write, Entscheidung Nutzer). The reason is shown to the office and the person only –
-- „krank“ is health data (DSGVO Art. 9); others see „abwesend“. Planning data, no audit trail (the
-- append-only log would keep the reason forever); deleted with the person's membership.
-- New notification kinds: planned on a project, incoming invoice received, deadline of a report.

CREATE TABLE absence (
  id          uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  user_id     uuid NOT NULL REFERENCES app_user (id),
  kind        text NOT NULL CHECK (kind IN ('vacation', 'sick', 'school', 'other')),
  start_date  date NOT NULL,
  end_date    date NOT NULL CHECK (end_date >= start_date),
  note        text CHECK (length(note) <= 200),
  created_by  uuid NOT NULL REFERENCES app_user (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('absence');
SELECT add_updated_at_trigger('absence');
CREATE INDEX absence_period_idx ON absence (tenant_id, start_date, end_date);
CREATE INDEX absence_user_idx ON absence (user_id, start_date);

ALTER TABLE notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('invoice_overdue', 'change_order_decided', 'report_signed', 'daywork_deadline',
                  'assignment_planned', 'incoming_invoice', 'report_deadline'));
