-- 0056 Plantafel Stufe 2: Einsätze – a person planned on a project for a period of days.
-- Planning only (not working times, not tax-relevant): changed and deleted freely by whoever may
-- edit projects; a person on two sites on one day is allowed (half days) and only marked in the UI.

CREATE TABLE schedule_assignment (
  id          uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  user_id     uuid NOT NULL REFERENCES app_user (id),
  project_id  uuid NOT NULL REFERENCES project (id),
  start_date  date NOT NULL,
  end_date    date NOT NULL CHECK (end_date >= start_date),
  note        text CHECK (length(note) <= 200),
  created_by  uuid NOT NULL REFERENCES app_user (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('schedule_assignment');
SELECT add_updated_at_trigger('schedule_assignment');
CREATE INDEX schedule_assignment_period_idx ON schedule_assignment (tenant_id, start_date, end_date);
CREATE INDEX schedule_assignment_user_idx ON schedule_assignment (user_id, start_date);
CREATE INDEX schedule_assignment_project_idx ON schedule_assignment (project_id);
