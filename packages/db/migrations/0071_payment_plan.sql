-- 0071 Zahlungsplan im Auftrag (Entscheidung Nutzer: Vorschlag je Abschlag): rates of an order
-- confirmation – a label and either a percentage of its net sum or a fixed net amount, optionally
-- with a condition (after a title / Baufortschritt). A new Abschlagsrechnung can take the next open
-- rate as a lump-sum position; the invoice stays editable. Plus Sicherheitseinbehalt and Bauumlage
-- as defaults per customer, copied into new invoices.

CREATE TABLE payment_plan_rate (
  id            uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  document_id   uuid NOT NULL REFERENCES document (id),
  sort          integer NOT NULL,
  label         text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  percent       numeric(7,4) CHECK (percent > 0 AND percent <= 100),
  amount_cents  bigint CHECK (amount_cents > 0),
  condition     text CHECK (length(condition) <= 300),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((percent IS NULL) <> (amount_cents IS NULL))
);
SELECT enable_tenant_rls('payment_plan_rate');
SELECT add_updated_at_trigger('payment_plan_rate');
SELECT add_audit_trigger('payment_plan_rate');
CREATE INDEX payment_plan_rate_document_idx ON payment_plan_rate (document_id, sort);

-- Only on order confirmations.
CREATE FUNCTION payment_plan_rate_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM document WHERE id = NEW.document_id AND type = 'order_confirmation') THEN
    RAISE EXCEPTION 'payment plan rates belong to an order confirmation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER trg_payment_plan_rate_check BEFORE INSERT OR UPDATE OF document_id ON payment_plan_rate
  FOR EACH ROW EXECUTE FUNCTION payment_plan_rate_check();

-- The position of an Abschlagsrechnung that bills a rate (copied with the position, e.g. Korrektur).
ALTER TABLE document_item ADD COLUMN payment_plan_rate_id uuid REFERENCES payment_plan_rate (id);
CREATE INDEX document_item_payment_plan_rate_idx ON document_item (payment_plan_rate_id)
  WHERE payment_plan_rate_id IS NOT NULL;

ALTER TABLE contact
  ADD COLUMN retention_percent numeric(7,4) CHECK (retention_percent >= 0 AND retention_percent <= 100),
  ADD COLUMN construction_levy_percent numeric(7,4)
    CHECK (construction_levy_percent >= 0 AND construction_levy_percent <= 100);
