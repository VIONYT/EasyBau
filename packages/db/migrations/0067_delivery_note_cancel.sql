-- 0067 Lieferscheine: Storno and anonymisation of the Empfangsbestätigung.
-- A finalized Lieferschein can be cancelled (status cancelled + reason) as long as no invoice
-- contains it; it keeps its number and stays cancelled. No Stornobeleg: a Lieferschein is no
-- Buchungsbeleg. Anonymising the document (0047) also replaces the signer's name and drops the
-- link to the signature image (the image file is deleted by the application).

-- Storno of a Lieferschein: the reason may be written together with the status change.
CREATE OR REPLACE FUNCTION document_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  mutable_after_finalize constant text[] := ARRAY['status', 'sent_at', 'updated_at'];
  purgeable constant text[] := ARRAY['subject', 'place_of_performance', 'intro_text', 'closing_text',
    'cancel_reason', 'contact_person_id', 'recipient_address_id', 'recipient_snapshot', 'purged_at',
    'updated_at'];
  mutable text[] := mutable_after_finalize;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.finalized_at IS NOT NULL THEN
      RAISE EXCEPTION 'finalized document % cannot be deleted', OLD.number
        USING ERRCODE = 'P0001', HINT = 'GoBD: cancel the document instead';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.finalized_at IS NOT NULL THEN
    IF OLD.purged_at IS NULL AND NEW.purged_at IS NOT NULL THEN
      IF NOT document_purge_allowed(OLD.id)
         OR (to_jsonb(NEW) - purgeable) IS DISTINCT FROM (to_jsonb(OLD) - purgeable) THEN
        RAISE EXCEPTION 'document % can only be anonymised after its retention period with an approval',
          OLD.number USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END IF;
    IF OLD.type = 'delivery_note' AND OLD.status <> 'cancelled' AND NEW.status = 'cancelled' THEN
      mutable := mutable || 'cancel_reason'::text;
    END IF;
    IF (to_jsonb(NEW) - mutable) IS DISTINCT FROM (to_jsonb(OLD) - mutable) THEN
      RAISE EXCEPTION 'finalized document % is immutable', OLD.number
        USING ERRCODE = 'P0001', HINT = 'GoBD: create a cancellation and a new document';
    END IF;
    IF NEW.status = 'draft' THEN
      RAISE EXCEPTION 'finalized document % cannot return to draft', OLD.number USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION document_cancellation_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target document;
BEGIN
  IF NEW.cancels_document_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.cancels_document_id IS DISTINCT FROM OLD.cancels_document_id) THEN
    SELECT * INTO target FROM document WHERE id = NEW.cancels_document_id;
    IF NOT FOUND OR target.type <> 'invoice' OR target.finalized_at IS NULL THEN
      RAISE EXCEPTION 'only a finalized invoice can be cancelled' USING ERRCODE = 'P0001';
    END IF;
    IF target.invoice_kind = 'cancellation' THEN
      RAISE EXCEPTION 'a cancellation cannot be cancelled' USING ERRCODE = 'P0001';
    END IF;
    IF target.status = 'cancelled' THEN
      RAISE EXCEPTION 'invoice % is already cancelled', target.number USING ERRCODE = 'P0001';
    END IF;
    IF target.project_id <> NEW.project_id THEN
      RAISE EXCEPTION 'a cancellation must belong to the project of the invoice' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status = 'cancelled' AND NEW.status <> 'cancelled' THEN
    RAISE EXCEPTION 'cancelled invoice % stays cancelled', OLD.number
      USING ERRCODE = 'P0001', HINT = 'GoBD: a cancellation cannot be undone, issue a new invoice';
  END IF;
  IF NEW.status = 'cancelled' AND (TG_OP = 'INSERT' OR OLD.status <> 'cancelled') THEN
    IF NEW.type = 'delivery_note' THEN
      IF TG_OP = 'INSERT' OR OLD.finalized_at IS NULL OR nullif(trim(NEW.cancel_reason), '') IS NULL THEN
        RAISE EXCEPTION 'only a finalized delivery note can be cancelled, with a reason' USING ERRCODE = 'P0001';
      END IF;
      IF EXISTS (SELECT 1 FROM document_item i JOIN document d ON d.id = i.document_id
                 WHERE i.delivery_note_id = NEW.id AND d.status <> 'cancelled'
                   AND d.invoice_kind IS DISTINCT FROM 'cancellation') THEN
        RAISE EXCEPTION 'delivery note % is part of an invoice', NEW.number USING ERRCODE = 'P0001';
      END IF;
    ELSIF NOT EXISTS (
      SELECT 1 FROM document s
      WHERE s.cancels_document_id = NEW.id AND s.finalized_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'document % can only be cancelled by a finalized cancellation', NEW.number
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- Anonymisation: name replaced, image unlinked; nothing else may ever change.
ALTER TABLE delivery_receipt ALTER COLUMN signature_asset_id DROP NOT NULL;
DROP TRIGGER trg_delivery_receipt_immutable ON delivery_receipt;
CREATE OR REPLACE FUNCTION delivery_receipt_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND EXISTS (SELECT 1 FROM document WHERE id = OLD.document_id AND purged_at IS NOT NULL)
     AND NEW.signer_name = 'Gelöscht' AND NEW.signature_asset_id IS NULL
     AND (to_jsonb(NEW) - ARRAY['signer_name', 'signature_asset_id'])
         IS NOT DISTINCT FROM (to_jsonb(OLD) - ARRAY['signer_name', 'signature_asset_id']) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% on delivery_receipt is not allowed', TG_OP USING ERRCODE = 'P0001';
END
$$;
CREATE TRIGGER trg_delivery_receipt_immutable BEFORE UPDATE OR DELETE ON delivery_receipt
  FOR EACH ROW EXECUTE FUNCTION delivery_receipt_immutable();

CREATE OR REPLACE FUNCTION redact_audit_payload(p_entity text, p_entity_id uuid)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  IF p_entity NOT IN ('contact', 'project', 'membership', 'invitation', 'user_signature',
                      'document', 'document_item', 'dunning_notice', 'delivery_receipt') THEN
    RAISE EXCEPTION 'audit events of % cannot be redacted', p_entity USING ERRCODE = 'P0001';
  END IF;
  IF p_entity IN ('document', 'document_item', 'dunning_notice') AND NOT EXISTS (
    SELECT 1 FROM document d
    LEFT JOIN document_item i ON i.document_id = d.id AND i.id = p_entity_id
    LEFT JOIN dunning_notice n ON n.invoice_id = d.id AND n.id = p_entity_id
    WHERE d.tenant_id = current_tenant_id() AND d.purged_at IS NOT NULL
      AND (d.id = p_entity_id OR i.id IS NOT NULL OR n.id IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'only audit events of anonymised documents can be redacted' USING ERRCODE = 'P0001';
  END IF;
  IF p_entity = 'delivery_receipt' AND NOT EXISTS (
    SELECT 1 FROM delivery_receipt r JOIN document d ON d.id = r.document_id
    WHERE r.id = p_entity_id AND d.tenant_id = current_tenant_id() AND d.purged_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'only audit events of anonymised documents can be redacted' USING ERRCODE = 'P0001';
  END IF;
  UPDATE audit_event SET before = NULL, after = NULL, redacted_at = now()
  WHERE tenant_id = current_tenant_id() AND entity = p_entity AND entity_id = p_entity_id
    AND hash_version = 2 AND redacted_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

CREATE OR REPLACE FUNCTION delivery_receipt_purge() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  r record;
BEGIN
  UPDATE delivery_receipt SET signer_name = 'Gelöscht', signature_asset_id = NULL
  WHERE document_id = NEW.id;
  -- After the update, so its own audit event (with the name in "before") is redacted as well.
  FOR r IN SELECT id FROM delivery_receipt WHERE document_id = NEW.id LOOP
    PERFORM redact_audit_payload('delivery_receipt', r.id);
  END LOOP;
  RETURN NULL;
END
$$;
CREATE TRIGGER trg_delivery_receipt_purge AFTER UPDATE OF purged_at ON document
  FOR EACH ROW WHEN (OLD.purged_at IS NULL AND NEW.purged_at IS NOT NULL)
  EXECUTE FUNCTION delivery_receipt_purge();
