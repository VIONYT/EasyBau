-- Nachkalkulation je Position (Entscheidung Nutzer): a cost allocation of an incoming invoice and a
-- cost recorded by hand can optionally name the contract position it belongs to, like time entries
-- (0060). The position belongs to a document of the same project.
ALTER TABLE incoming_invoice_allocation ADD COLUMN document_item_id uuid REFERENCES document_item (id);
ALTER TABLE project_cost ADD COLUMN document_item_id uuid REFERENCES document_item (id);
CREATE INDEX incoming_invoice_allocation_item_idx ON incoming_invoice_allocation (document_item_id)
  WHERE document_item_id IS NOT NULL;
CREATE INDEX project_cost_item_idx ON project_cost (document_item_id) WHERE document_item_id IS NOT NULL;

CREATE OR REPLACE FUNCTION cost_item_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.document_item_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM document_item i JOIN document d ON d.id = i.document_id
    WHERE i.id = NEW.document_item_id AND d.project_id IS NOT DISTINCT FROM NEW.project_id) THEN
    RAISE EXCEPTION 'cost position must belong to the same project' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER trg_incoming_invoice_allocation_item
  BEFORE INSERT OR UPDATE OF document_item_id ON incoming_invoice_allocation
  FOR EACH ROW EXECUTE FUNCTION cost_item_check();
CREATE TRIGGER trg_project_cost_item BEFORE INSERT OR UPDATE OF document_item_id ON project_cost
  FOR EACH ROW EXECUTE FUNCTION cost_item_check();
