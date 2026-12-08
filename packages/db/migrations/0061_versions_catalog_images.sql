-- 0061 Angebot ausgebaut (Entscheidungen Nutzer):
-- * Nachtragsversionen: a change order can get a new version like a quote (number N01-V2). All
--   versions share the Nachtrag number, so the number is unique per contract and version.
-- * Bild an Stammdaten: only shown in the catalog (never put into documents), stored as company
--   asset (insert-only like logos).

ALTER TABLE change_order_meta ADD COLUMN version smallint NOT NULL DEFAULT 1 CHECK (version > 0);
DROP INDEX change_order_number_uq;
CREATE UNIQUE INDEX change_order_number_uq ON change_order_meta (contract_document_id, number, version);

ALTER TABLE tenant_asset DROP CONSTRAINT tenant_asset_kind_check;
ALTER TABLE tenant_asset ADD CONSTRAINT tenant_asset_kind_check
  CHECK (kind IN ('logo', 'signature', 'attachment', 'catalog_image'));

ALTER TABLE catalog_item ADD COLUMN image_asset_id uuid REFERENCES tenant_asset (id);
