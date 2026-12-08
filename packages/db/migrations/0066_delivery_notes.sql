-- 0066 Lieferscheine: Empfangsbestätigung and Sammelrechnung (Entscheidungen Nutzer).
-- The recipient signs on the device when the delivery note is finalized; name, time and drawing
-- are frozen into the archived PDF, so the receipt can never change afterwards.
-- document_item.delivery_note_id: an invoice position taken over from a delivery note. It travels
-- with copyItems (Storno, Rechnung korrigieren) like source_report_id, so the delivery note counts
-- as billed exactly while a finalized, not cancelled invoice contains it.

CREATE TABLE delivery_receipt (
  id                 uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id          uuid NOT NULL REFERENCES tenant (id),
  document_id        uuid NOT NULL UNIQUE REFERENCES document (id),
  signer_name        text NOT NULL CHECK (length(trim(signer_name)) BETWEEN 1 AND 200),
  signature_asset_id uuid NOT NULL REFERENCES tenant_asset (id),
  signed_at          timestamptz NOT NULL DEFAULT now(),
  created_by         uuid NOT NULL REFERENCES app_user (id)
);
SELECT enable_tenant_rls('delivery_receipt');
SELECT add_audit_trigger('delivery_receipt');
CREATE TRIGGER trg_delivery_receipt_immutable BEFORE UPDATE OR DELETE ON delivery_receipt
  FOR EACH ROW EXECUTE FUNCTION reject_modification();

CREATE OR REPLACE FUNCTION delivery_receipt_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM document WHERE id = NEW.document_id AND type = 'delivery_note'
                 AND status = 'draft') THEN
    RAISE EXCEPTION 'receipt only for a delivery note being finalized' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER trg_delivery_receipt_check BEFORE INSERT ON delivery_receipt
  FOR EACH ROW EXECUTE FUNCTION delivery_receipt_check();

ALTER TABLE document_item ADD COLUMN delivery_note_id uuid REFERENCES document (id);
CREATE INDEX document_item_delivery_note_idx ON document_item (delivery_note_id)
  WHERE delivery_note_id IS NOT NULL;
