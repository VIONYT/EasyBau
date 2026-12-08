-- 0064 Suche mit Trigramm-Index: the global search filters with ILIKE '%…%', which a B-tree index
-- cannot serve. pg_trgm (in the PostgreSQL contrib package, a trusted extension) lets GIN indexes
-- answer these queries, so the search stays fast with many documents and positions.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS project_name_trgm ON project USING gin (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS contact_display_name_trgm ON contact USING gin (display_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS document_subject_trgm ON document USING gin (subject gin_trgm_ops);
CREATE INDEX IF NOT EXISTS catalog_item_short_text_trgm ON catalog_item USING gin (short_text gin_trgm_ops);
CREATE INDEX IF NOT EXISTS file_filename_trgm ON file USING gin (filename gin_trgm_ops);
-- Positionen (new in the search): short and long text.
CREATE INDEX IF NOT EXISTS document_item_short_text_trgm ON document_item USING gin (short_text gin_trgm_ops);
CREATE INDEX IF NOT EXISTS document_item_long_text_trgm ON document_item USING gin (long_text gin_trgm_ops);
