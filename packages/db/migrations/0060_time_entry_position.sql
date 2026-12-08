-- 0060 Nachkalkulation (Entscheidungen Nutzer): the Kostensatz of the person's Lohngruppe is frozen
-- when a time entry is approved (later wage changes do not rewrite past costs), and a time entry may
-- name the contract position it was worked on (Ist per position).

ALTER TABLE time_entry
  ADD COLUMN cost_per_hour_cents bigint CHECK (cost_per_hour_cents >= 0),
  ADD COLUMN document_item_id uuid REFERENCES document_item (id);
CREATE INDEX time_entry_item_idx ON time_entry (document_item_id) WHERE document_item_id IS NOT NULL;

-- The position belongs to a document of the same project (like 0009).
CREATE OR REPLACE FUNCTION time_entry_item_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.document_item_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM document_item i JOIN document d ON d.id = i.document_id
    WHERE i.id = NEW.document_item_id AND d.project_id = NEW.project_id) THEN
    RAISE EXCEPTION 'time entry position must belong to the same project' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER trg_time_entry_item BEFORE INSERT ON time_entry
  FOR EACH ROW EXECUTE FUNCTION time_entry_item_check();

-- A reversal also mirrors the position and the frozen rate.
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
         original.end_time, original.break_minutes, original.document_item_id,
         original.cost_per_hour_cents)
        IS DISTINCT FROM
        (NEW.user_id, NEW.project_id, NEW.work_date, NEW.start_time, NEW.end_time, NEW.break_minutes,
         NEW.document_item_id, NEW.cost_per_hour_cents) THEN
    RAISE EXCEPTION 'a reversal must mirror an approved time entry' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;

-- Approved entries are locked; before approval only the approval (with the frozen rate) may be set.
CREATE OR REPLACE FUNCTION time_entry_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.approved_at IS NOT NULL THEN
    RAISE EXCEPTION 'approved time entry % cannot be changed, record a reversal instead', OLD.id
      USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE'
     AND (NEW.cost_per_hour_cents IS DISTINCT FROM OLD.cost_per_hour_cents AND NEW.approved_at IS NULL
          -- minutes is generated after BEFORE triggers, so it is left out here (it follows the times).
          OR (to_jsonb(NEW) - 'approved_at' - 'approved_by' - 'minutes' - 'cost_per_hour_cents')
             IS DISTINCT FROM
             (to_jsonb(OLD) - 'approved_at' - 'approved_by' - 'minutes' - 'cost_per_hour_cents')) THEN
    RAISE EXCEPTION 'time entry % cannot be changed, delete and record it again', OLD.id
      USING ERRCODE = 'P0001';
  END IF;
  RETURN CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END;
END
$$;
