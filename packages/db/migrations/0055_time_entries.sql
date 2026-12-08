-- 0055 Zeiterfassung (Phase 2): working times recorded afterwards (Nachtragen) per person, project
-- and day. Until approved an entry may be deleted (and recorded again); once approved by the office
-- it is locked, and a mistake is corrected by a reversal (Gegenbuchung) – like payments (0022).
-- Lohnunterlagen: audited, never deleted after approval.

CREATE TABLE time_entry (
  id                 uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id          uuid NOT NULL REFERENCES tenant (id),
  user_id            uuid NOT NULL REFERENCES app_user (id),
  project_id         uuid NOT NULL REFERENCES project (id),
  work_date          date NOT NULL,
  start_time         time NOT NULL,
  -- shortcut: no shifts over midnight (record two entries), until a night-shift company needs them
  end_time           time NOT NULL CHECK (end_time > start_time),
  break_minutes      integer NOT NULL DEFAULT 0 CHECK (break_minutes BETWEEN 0 AND 720),
  minutes            integer GENERATED ALWAYS AS (
                       (extract(epoch FROM end_time - start_time)::integer / 60) - break_minutes) STORED,
  note               text CHECK (length(note) <= 500),
  -- A reversal repeats its original and counts negatively; at most one per entry.
  reverses_entry_id  uuid UNIQUE REFERENCES time_entry (id),
  approved_at        timestamptz,
  approved_by        uuid REFERENCES app_user (id),
  created_by         uuid NOT NULL REFERENCES app_user (id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (minutes > 0),
  CHECK ((approved_at IS NULL) = (approved_by IS NULL))
);
SELECT enable_tenant_rls('time_entry');
SELECT add_audit_trigger('time_entry');
CREATE INDEX time_entry_user_date_idx ON time_entry (tenant_id, user_id, work_date);
CREATE INDEX time_entry_project_idx ON time_entry (project_id);

-- A reversal mirrors an approved original exactly and is approved itself.
CREATE OR REPLACE FUNCTION time_entry_reversal_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  original time_entry;
BEGIN
  IF NEW.reverses_entry_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT * INTO original FROM time_entry WHERE id = NEW.reverses_entry_id;
  IF original.id IS NULL OR original.approved_at IS NULL OR original.reverses_entry_id IS NOT NULL
     OR NEW.approved_at IS NULL
     OR (original.user_id, original.project_id, original.work_date, original.start_time,
         original.end_time, original.break_minutes)
        IS DISTINCT FROM
        (NEW.user_id, NEW.project_id, NEW.work_date, NEW.start_time, NEW.end_time, NEW.break_minutes) THEN
    RAISE EXCEPTION 'a reversal must mirror an approved time entry' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER trg_time_entry_reversal BEFORE INSERT ON time_entry
  FOR EACH ROW EXECUTE FUNCTION time_entry_reversal_check();

-- Approved entries are locked; before approval only the approval itself may be set.
CREATE OR REPLACE FUNCTION time_entry_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.approved_at IS NOT NULL THEN
    RAISE EXCEPTION 'approved time entry % cannot be changed, record a reversal instead', OLD.id
      USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE'
     -- minutes is generated after BEFORE triggers, so it is left out here (it follows the times).
     AND (to_jsonb(NEW) - 'approved_at' - 'approved_by' - 'minutes') IS DISTINCT FROM
         (to_jsonb(OLD) - 'approved_at' - 'approved_by' - 'minutes') THEN
    RAISE EXCEPTION 'time entry % cannot be changed, delete and record it again', OLD.id
      USING ERRCODE = 'P0001';
  END IF;
  RETURN CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END;
END
$$;
CREATE TRIGGER trg_time_entry_guard BEFORE UPDATE OR DELETE ON time_entry
  FOR EACH ROW EXECUTE FUNCTION time_entry_guard();
