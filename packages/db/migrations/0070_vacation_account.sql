-- 0070 Urlaubskonten (Entscheidung Nutzer: Konto + Hinweis): entitlement per person and year and the
-- Resturlaub from the previous year, both entered by the office. Taken days come from the vacation
-- absences (Plantafel). Absences can be half days. Like absences: planning/HR data, no audit trail,
-- deleted with the membership.

ALTER TABLE absence ADD COLUMN half_day boolean NOT NULL DEFAULT false;
ALTER TABLE absence ADD CONSTRAINT absence_half_day_check CHECK (NOT half_day OR start_date = end_date);

CREATE TABLE vacation_account (
  tenant_id          uuid NOT NULL REFERENCES tenant (id),
  user_id            uuid NOT NULL REFERENCES app_user (id),
  year               smallint NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  entitlement_days   numeric(4, 1) NOT NULL CHECK (entitlement_days BETWEEN 0 AND 100
                                                   AND entitlement_days * 2 = trunc(entitlement_days * 2)),
  carried_over_days  numeric(4, 1) NOT NULL DEFAULT 0 CHECK (carried_over_days BETWEEN -100 AND 100
                                                   AND carried_over_days * 2 = trunc(carried_over_days * 2)),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, year)
);
SELECT enable_tenant_rls('vacation_account');
SELECT add_updated_at_trigger('vacation_account');
