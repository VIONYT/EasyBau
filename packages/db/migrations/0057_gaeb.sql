-- GAEB DA XML (X83 in, X84 out): an LV imported from GAEB keeps the Ordnungszahlen of the tender,
-- so the bid (X84) matches it. The OZ mask (BoQBkdn), BoQ ID and names of the tender are kept here;
-- null = ordinary document with OZ 1, 1.1 … computed by the app.
ALTER TABLE document ADD COLUMN gaeb jsonb;
