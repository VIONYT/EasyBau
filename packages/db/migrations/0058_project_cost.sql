-- 0058 Nachkalkulation: costs recorded by hand per project (own machines, cash receipts, disposal …)
-- next to incoming invoices and approved working times. Net amounts, negative = credit. Changing and
-- deleting is allowed (no Beleg of its own), every change is in the audit log.

CREATE TABLE project_cost (
  id           uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  project_id   uuid NOT NULL REFERENCES project (id),
  cost_date    date NOT NULL,
  cost_type    text NOT NULL
                 CHECK (cost_type IN ('material', 'labor', 'equipment', 'subcontract', 'other')),
  description  text NOT NULL CHECK (length(description) BETWEEN 1 AND 300),
  net_cents    bigint NOT NULL CHECK (net_cents <> 0),
  created_by   uuid NOT NULL REFERENCES app_user (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('project_cost');
SELECT add_audit_trigger('project_cost');
SELECT add_updated_at_trigger('project_cost');
CREATE INDEX project_cost_project_idx ON project_cost (project_id, cost_date);
CREATE TRIGGER trg_project_cost_keep_project BEFORE UPDATE OF project_id ON project_cost
  FOR EACH ROW EXECUTE FUNCTION keep_project();
