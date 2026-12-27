-- 0078 Online-Annahme (ADR 0015): the customer opens an Angebot or Nachtrag with a link, accepts it
-- („Zahlungspflichtig beauftragen“) or declines, and a consumer can withdraw on the same page
-- (§ 356a BGB). No login: the link carries a random token, only its SHA-256 is stored.

CREATE TABLE offer_link (
  id                 uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id          uuid NOT NULL REFERENCES tenant (id),
  document_id        uuid NOT NULL REFERENCES document (id),
  token_hash         bytea NOT NULL UNIQUE,
  -- Verbraucher: gets the Widerrufsbelehrung as it was when the link was made.
  consumer           boolean NOT NULL,
  withdrawal_notice  text,
  expires_on         date NOT NULL,
  created_by         uuid NOT NULL REFERENCES app_user (id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  revoked_at         timestamptz,
  CHECK (NOT consumer OR length(trim(withdrawal_notice)) > 0)
);
SELECT enable_tenant_rls('offer_link');
REVOKE DELETE ON offer_link FROM opc_app;
CREATE INDEX offer_link_document_idx ON offer_link (document_id);

-- The answer. Name, e-mail, message and Unterschrift (in the archived Annahmeerklärung) are the
-- customer's; the row changes only twice: the withdrawal (once) and the anonymisation (0047).
CREATE TABLE offer_response (
  id                 uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id          uuid NOT NULL REFERENCES tenant (id),
  document_id        uuid NOT NULL UNIQUE REFERENCES document (id),
  link_id            uuid NOT NULL REFERENCES offer_link (id),
  decision           text NOT NULL CHECK (decision IN ('accepted', 'rejected')),
  signer_name        text NOT NULL CHECK (length(trim(signer_name)) BETWEEN 1 AND 200),
  signer_email       text,
  message            text CHECK (length(message) <= 2000),
  consumer           boolean NOT NULL,
  -- Wording of the request to start before the Widerrufsfrist ends, as shown (NULL = not asked for).
  early_start_text   text,
  withdrawal_until   date,
  -- The original the customer saw and accepted.
  document_sha256    bytea NOT NULL,
  decided_at         timestamptz NOT NULL,
  withdrawn_at       timestamptz,
  withdrawn_name     text,
  withdrawn_email    text,
  withdrawal_message text CHECK (length(withdrawal_message) <= 2000),
  CHECK (withdrawn_at IS NULL OR decision = 'accepted'),
  CHECK ((withdrawal_until IS NOT NULL) = (consumer AND decision = 'accepted'))
);
SELECT enable_tenant_rls('offer_response');
SELECT add_audit_trigger('offer_response');

CREATE FUNCTION offer_link_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
     OR (to_jsonb(NEW) - 'revoked_at') IS DISTINCT FROM (to_jsonb(OLD) - 'revoked_at') THEN
    RAISE EXCEPTION 'an offer link can only be revoked' USING ERRCODE = 'P0001';
  END IF;
  -- After the answer the link leads to the withdrawal: it must stay open.
  IF EXISTS (SELECT 1 FROM offer_response WHERE document_id = OLD.document_id) THEN
    RAISE EXCEPTION 'the link of an answered offer stays open' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER trg_offer_link_guard BEFORE UPDATE ON offer_link
  FOR EACH ROW EXECUTE FUNCTION offer_link_guard();

CREATE FUNCTION offer_response_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  withdrawal constant text[] := ARRAY['withdrawn_at', 'withdrawn_name', 'withdrawn_email', 'withdrawal_message'];
  personal constant text[] := ARRAY['signer_name', 'signer_email', 'message', 'withdrawn_name',
                                    'withdrawn_email', 'withdrawal_message'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (
      SELECT 1 FROM document d JOIN offer_link l ON l.document_id = d.id
      WHERE d.id = NEW.document_id AND l.id = NEW.link_id AND d.finalized_at IS NOT NULL
        AND d.type IN ('quote', 'change_order')) THEN
      RAISE EXCEPTION 'only a finished offer can be answered through its own link' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL
       AND (to_jsonb(NEW) - withdrawal) IS NOT DISTINCT FROM (to_jsonb(OLD) - withdrawal) THEN
      RETURN NEW;
    END IF;
    IF EXISTS (SELECT 1 FROM document WHERE id = OLD.document_id AND purged_at IS NOT NULL)
       AND (to_jsonb(NEW) - personal) IS NOT DISTINCT FROM (to_jsonb(OLD) - personal) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION '% on offer_response is not allowed', TG_OP USING ERRCODE = 'P0001';
END
$$;
CREATE TRIGGER trg_offer_response_guard BEFORE INSERT OR UPDATE OR DELETE ON offer_response
  FOR EACH ROW EXECUTE FUNCTION offer_response_guard();

-- The customer has no login, so the link is looked up by token hash (like an invitation).
CREATE FUNCTION offer_link_by_token(p_token_hash bytea)
RETURNS TABLE (id uuid, tenant_id uuid, document_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT l.id, l.tenant_id, l.document_id FROM offer_link l WHERE l.token_hash = p_token_hash
$$;
REVOKE ALL ON FUNCTION offer_link_by_token(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION offer_link_by_token(bytea) TO opc_app;

-- New kind of original: the Annahmeerklärung (PDF/A with the drawn Unterschrift).
ALTER TABLE document_artifact DROP CONSTRAINT document_artifact_kind_check;
ALTER TABLE document_artifact ADD CONSTRAINT document_artifact_kind_check CHECK (kind IN (
  'pdf', 'zugferd_pdf', 'zugferd_xml', 'xrechnung_xml', 'validation_report', 'attachment',
  'dunning_pdf', 'incoming_original', 'acceptance_pdf'));
CREATE UNIQUE INDEX document_artifact_acceptance_uq ON document_artifact (document_id)
  WHERE kind = 'acceptance_pdf';

ALTER TABLE email_message DROP CONSTRAINT email_message_kind_check;
ALTER TABLE email_message ADD CONSTRAINT email_message_kind_check CHECK (kind IN (
  'invitation', 'test', 'document', 'dunning', 'password_reset', 'email_verify',
  'operations_alert', 'email_change', 'security_notice', 'notification', 'offer_confirmation'));

-- Retention (0048): an answer is a received Handelsbrief, kept 6 years from its own year.
CREATE OR REPLACE FUNCTION document_retention_end(p_document uuid)
RETURNS date LANGUAGE sql STABLE AS $$
  SELECT greatest(
    make_date(extract(year FROM greatest(d.document_date,
                                         (d.finalized_at AT TIME ZONE 'Europe/Berlin')::date))::int
              + CASE WHEN d.type IN ('invoice', 'credit_note') THEN t.retention_years ELSE 6 END, 12, 31),
    (SELECT max(a.locked_until) FROM document_artifact a WHERE a.document_id = d.id),
    (SELECT make_date(extract(year FROM max(n.notice_date))::int + 6, 12, 31)
       FROM dunning_notice n WHERE n.invoice_id = d.id),
    (SELECT make_date(extract(year FROM max(p.paid_on))::int + t.retention_years, 12, 31)
       FROM payment p WHERE p.invoice_id = d.id),
    (SELECT make_date(extract(year FROM max(r.created_at))::int + t.retention_years, 12, 31)
       FROM receivable_adjustment r WHERE r.invoice_id = d.id),
    (SELECT make_date(extract(year FROM greatest(o.decided_at, o.withdrawn_at)
                              AT TIME ZONE 'Europe/Berlin')::int + 6, 12, 31)
       FROM offer_response o WHERE o.document_id = d.id)
  )
  FROM document d JOIN tenant t ON t.id = d.tenant_id
  WHERE d.id = p_document AND d.finalized_at IS NOT NULL
$$;

-- Anonymisation of the document (0047) also covers the answer and its audit payloads.
CREATE OR REPLACE FUNCTION redact_audit_payload(p_entity text, p_entity_id uuid)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  IF p_entity NOT IN ('contact', 'project', 'membership', 'invitation', 'user_signature',
                      'document', 'document_item', 'dunning_notice', 'delivery_receipt',
                      'offer_response') THEN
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
  IF p_entity IN ('delivery_receipt', 'offer_response') AND NOT EXISTS (
    SELECT 1 FROM document d
    WHERE d.tenant_id = current_tenant_id() AND d.purged_at IS NOT NULL
      AND d.id IN (SELECT document_id FROM delivery_receipt WHERE p_entity = 'delivery_receipt' AND id = p_entity_id
                   UNION ALL
                   SELECT document_id FROM offer_response WHERE p_entity = 'offer_response' AND id = p_entity_id)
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

CREATE FUNCTION offer_response_purge() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  r record;
BEGIN
  UPDATE offer_response SET
    signer_name = 'Gelöscht', signer_email = NULL, message = NULL,
    withdrawn_name = CASE WHEN withdrawn_name IS NULL THEN NULL ELSE 'Gelöscht' END,
    withdrawn_email = NULL, withdrawal_message = NULL
  WHERE document_id = NEW.id;
  -- After the update, so its own audit event (with the name in "before") is redacted as well.
  FOR r IN SELECT id FROM offer_response WHERE document_id = NEW.id LOOP
    PERFORM redact_audit_payload('offer_response', r.id);
    DELETE FROM notification WHERE ref_id = r.id;
  END LOOP;
  RETURN NULL;
END
$$;
CREATE TRIGGER trg_offer_response_purge AFTER UPDATE OF purged_at ON document
  FOR EACH ROW WHEN (OLD.purged_at IS NULL AND NEW.purged_at IS NOT NULL)
  EXECUTE FUNCTION offer_response_purge();
