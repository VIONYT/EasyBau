-- 0077 Fristenwächter: dates nobody may forget – Abnahme, end of the Gewährleistung and due date of
-- the Sicherheitseinbehalt per project, and the Freistellungsbescheinigung (§ 48b EStG) of the
-- company and of Nachunternehmer. Only dates are stored: whether VOB/B or BGB applies is decided by
-- the contract; the app only suggests the usual periods.

ALTER TABLE project
  ADD COLUMN accepted_on date,
  ADD COLUMN warranty_until date,
  ADD COLUMN retention_due_on date,
  ADD CONSTRAINT project_warranty_check CHECK (warranty_until >= accepted_on),
  ADD CONSTRAINT project_retention_due_check CHECK (retention_due_on >= accepted_on);
CREATE INDEX project_warranty_idx ON project (tenant_id, warranty_until) WHERE warranty_until IS NOT NULL;

ALTER TABLE tenant ADD COLUMN exemption_valid_until date;
ALTER TABLE contact ADD COLUMN exemption_valid_until date;

-- The new reminders name the contact, its projects and Mängel: they go with the contact when it is
-- erased, like those about its documents (0049).
CREATE OR REPLACE FUNCTION notification_forget_contact() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM notification
  WHERE ref_id = NEW.id
     OR ref_id IN (SELECT d.id FROM document d
                   WHERE d.contact_id = NEW.id OR d.contact_person_id = NEW.id
                   UNION ALL
                   SELECT p.id FROM project p WHERE p.customer_id = NEW.id
                   UNION ALL
                   SELECT f.id FROM defect f JOIN project p ON p.id = f.project_id
                   WHERE p.customer_id = NEW.id OR f.assignee_contact_id = NEW.id)
     -- „Mängel sind zu beheben“ belongs to a project and a date, not to one Mangel.
     OR route IN (SELECT '/projekte/' || p.id || '/maengel' FROM project p WHERE p.customer_id = NEW.id);
  RETURN NULL;
END $$;
