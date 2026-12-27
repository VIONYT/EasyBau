-- 0076 Mängelliste: defects of a project with place, photos, deadline and the person or
-- Nachunternehmer (contact) who fixes them. Closing in one or two steps is a company setting
-- (tenant.settings.documents.defectTwoStep, Entscheidung Nutzer); the API checks it.

CREATE TABLE defect (
  id                  uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id           uuid NOT NULL REFERENCES tenant (id),
  project_id          uuid NOT NULL REFERENCES project (id),
  number              integer NOT NULL CHECK (number > 0),
  title               text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description         text CHECK (length(description) <= 5000),
  location            text CHECK (length(location) <= 200),
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'fixed', 'done')),
  due_on              date,
  assignee_user_id    uuid REFERENCES app_user (id),
  assignee_contact_id uuid REFERENCES contact (id),
  -- Rückmeldung: what was done, or why it was opened again.
  note                text CHECK (length(note) <= 1000),
  source_report_id    uuid REFERENCES report (id),
  created_by          uuid NOT NULL REFERENCES app_user (id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  fixed_at            timestamptz,
  fixed_by            uuid REFERENCES app_user (id),
  done_at             timestamptz,
  done_by             uuid REFERENCES app_user (id),
  UNIQUE (project_id, number),
  CHECK (assignee_user_id IS NULL OR assignee_contact_id IS NULL),
  CHECK ((status = 'done') = (done_at IS NOT NULL)),
  CHECK (status <> 'fixed' OR fixed_at IS NOT NULL)
);
SELECT enable_tenant_rls('defect');
SELECT add_audit_trigger('defect');
SELECT add_updated_at_trigger('defect');
CREATE INDEX defect_open_idx ON defect (tenant_id, due_on) WHERE status <> 'done';
CREATE INDEX defect_assignee_user_idx ON defect (assignee_user_id) WHERE status <> 'done';
CREATE INDEX defect_assignee_contact_idx ON defect (assignee_contact_id);
CREATE INDEX defect_source_report_idx ON defect (source_report_id);
CREATE TRIGGER trg_defect_keep_project BEFORE UPDATE OF project_id ON defect
  FOR EACH ROW EXECUTE FUNCTION keep_project();

-- References stay inside the project and the company (foreign keys do not check either).
CREATE FUNCTION defect_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.source_report_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM report WHERE id = NEW.source_report_id AND project_id = NEW.project_id) THEN
    RAISE EXCEPTION 'report of another project' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.assignee_user_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.assignee_user_id IS DISTINCT FROM OLD.assignee_user_id)
     AND NOT EXISTS (SELECT 1 FROM membership
                     WHERE tenant_id = NEW.tenant_id AND user_id = NEW.assignee_user_id) THEN
    RAISE EXCEPTION 'user % is not a member of this company', NEW.assignee_user_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NEW.assignee_contact_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM contact WHERE id = NEW.assignee_contact_id AND tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'contact of another company' USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER trg_defect_check
  BEFORE INSERT OR UPDATE OF source_report_id, assignee_user_id, assignee_contact_id ON defect
  FOR EACH ROW EXECUTE FUNCTION defect_check();

-- Last number per project: a number is never given twice, also not after an entry was deleted
-- (printed lists name it). Not on project itself: every defect would change its updated_at.
CREATE TABLE defect_counter (
  project_id   uuid PRIMARY KEY REFERENCES project (id),
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  last_number  integer NOT NULL
);
SELECT enable_tenant_rls('defect_counter');

CREATE TABLE defect_photo (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  defect_id   uuid NOT NULL REFERENCES defect (id) ON DELETE CASCADE,
  file_id     uuid NOT NULL REFERENCES file (id) ON DELETE RESTRICT,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (defect_id, file_id)
);
SELECT enable_tenant_rls('defect_photo');
SELECT add_audit_trigger('defect_photo');
CREATE INDEX defect_photo_file_idx ON defect_photo (file_id);

CREATE FUNCTION defect_photo_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM file f JOIN defect d ON d.project_id = f.project_id
                 WHERE f.id = NEW.file_id AND d.id = NEW.defect_id) THEN
    RAISE EXCEPTION 'photo belongs to another project' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER trg_defect_photo_check BEFORE INSERT OR UPDATE ON defect_photo
  FOR EACH ROW EXECUTE FUNCTION defect_photo_check();

-- New kinds of notifications: Mängel (this migration), Fristenwächter (0077), Online-Annahme (0078).
DO $$
DECLARE
  kinds constant text := $k$ARRAY['invoice_overdue', 'change_order_decided', 'report_signed',
    'daywork_deadline', 'assignment_planned', 'incoming_invoice', 'report_deadline',
    'defect_assigned', 'defect_fixed', 'defect_due', 'warranty_end', 'retention_due',
    'exemption_expiring', 'offer_followup', 'offer_answered']::text[]$k$;
BEGIN
  ALTER TABLE notification DROP CONSTRAINT notification_kind_check;
  EXECUTE 'ALTER TABLE notification ADD CONSTRAINT notification_kind_check CHECK (kind = ANY (' || kinds || '))';
  ALTER TABLE membership DROP CONSTRAINT membership_notify_email_check;
  EXECUTE 'ALTER TABLE membership ADD CONSTRAINT membership_notify_email_check CHECK (notify_email <@ ' || kinds || ')';
  ALTER TABLE membership DROP CONSTRAINT membership_notify_push_check;
  EXECUTE 'ALTER TABLE membership ADD CONSTRAINT membership_notify_push_check CHECK (notify_push <@ ' || kinds || ')';
END
$$;
