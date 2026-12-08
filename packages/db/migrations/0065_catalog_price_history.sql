-- 0065 Preisverlauf der Stammdaten (Entscheidung Nutzer: bei jeder Preisänderung): every new
-- EK/VK of a catalog item is kept with time, person and source. Written by a trigger, so every
-- path (editor, CSV import, DATANORM takeover) is covered. Source: `app.price_source` set by the
-- API for the transaction ('csv', 'datanorm'), else 'manual'.

CREATE TABLE IF NOT EXISTS catalog_price_change (
  id              uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id       uuid NOT NULL REFERENCES tenant (id) ON DELETE CASCADE,
  catalog_item_id uuid NOT NULL REFERENCES catalog_item (id) ON DELETE CASCADE,
  changed_at      timestamptz NOT NULL DEFAULT now(),
  changed_by      uuid REFERENCES app_user (id),
  source          text NOT NULL CHECK (source IN ('manual', 'csv', 'datanorm')),
  cost_cents      bigint NOT NULL,
  price_cents     bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS catalog_price_change_item_idx
  ON catalog_price_change (catalog_item_id, changed_at DESC);

CREATE OR REPLACE FUNCTION catalog_price_history() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.cost_cents = OLD.cost_cents AND NEW.price_cents = OLD.price_cents THEN
    RETURN NEW;
  END IF;
  INSERT INTO catalog_price_change (tenant_id, catalog_item_id, changed_by, source, cost_cents, price_cents)
  VALUES (NEW.tenant_id, NEW.id, nullif(current_setting('app.user_id', true), '')::uuid,
          coalesce(nullif(current_setting('app.price_source', true), ''), 'manual'),
          NEW.cost_cents, NEW.price_cents);
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS catalog_price_history ON catalog_item;
CREATE TRIGGER catalog_price_history AFTER INSERT OR UPDATE OF cost_cents, price_cents ON catalog_item
  FOR EACH ROW EXECUTE FUNCTION catalog_price_history();

-- Existing entries start their history with today's prices.
INSERT INTO catalog_price_change (tenant_id, catalog_item_id, changed_at, source, cost_cents, price_cents)
SELECT i.tenant_id, i.id, i.updated_at, CASE WHEN i.source = 'datanorm' THEN 'datanorm' ELSE 'manual' END,
       i.cost_cents, i.price_cents
FROM catalog_item i
WHERE NOT EXISTS (SELECT 1 FROM catalog_price_change c WHERE c.catalog_item_id = i.id);

SELECT enable_tenant_rls('catalog_price_change');
